import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { type ApprovalIssuerShape, type KernelShape, makeApprovalIssuer, makeKernel, withApproval, withInvocation } from '@maocode/kernel'
import { human } from '@maocode/kernel-test/invocation'
import { node } from '@maocode/storage-sqlite/node'
import { threadsPlugin } from '@maocode/threads'
import { threadsCreate } from '@maocode/threads/contracts'
import { makeNodeHttpServer } from '@maocode/transport'
import { ChildProcess, ChildProcessSpawner } from 'effect/process'
import { Effect, FileSystem, Path, Schema, Stream } from 'effect'
import { HttpServer } from 'effect/http'
import { TestClock } from 'effect/testing'
import { type PortalsError, type PortalRefusedReason, portalsClose, portalsList, portalsOpen, portalsPlugin } from '../src/index.ts'

/**
 * Public links (`portals.publish`): a configured tunnel command exposes an open portal at a public URL, the URL is
 * recorded on the portal and in the audit trail, and `portals.close` (or `portals.unpublish`) stops the tunnel again.
 * A real loopback listener, a real SQLite file and a real child process: no mocks.
 */

const alice = human('alice')

/**
 * The tunnel this test pretends to be. It prints a public URL only after the plugin handed it the portal's loopback
 * target, then stays up like a tunnel does. Plain JS on purpose: a fixture may not import `node:*` either.
 */
const tunnelScript = `const target = process.argv[2]
if (typeof target !== 'string' || !target.startsWith('http://127.0.0.1:')) {
  console.error('the tunnel was not given a loopback target')
  process.exit(9)
}
console.log('https://fake.example/abc')
setInterval(() => {}, 1000)
`

/** A real loopback listener on a free port: what a portal carries and what the tunnel forwards to. */
const listenerPort = Effect.map(makeNodeHttpServer({ port: 0, host: '127.0.0.1' }), server => Number(new URL(HttpServer.formatAddress(server.address)).port))

const approvalIssuer: ApprovalIssuerShape = makeApprovalIssuer()

/** `portals.publish` decoded as the test reads it: the portal, with the public URL the tunnel printed. */
const PublishedPortal = Schema.Struct({ id: Schema.String, status: Schema.Literal('open'), publicUrl: Schema.NullOr(Schema.String) })

const publish = (kernel: KernelShape, id: string) => {
  const input = { id, confirm: true }
  return kernel
    .invokeEncoded('portals.publish', input)
    .pipe(withInvocation(alice), withApproval(approvalIssuer.issue({ operationId: 'portals.publish', input, by: 'alice' })))
}

/** Every process whose command line names the fixture: the tunnel, seen from the operating system. */
const tunnelProcesses = (script: string) =>
  Effect.gen(function* () {
    const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
    const ps = yield* spawner.spawn(ChildProcess.make('ps', ['-axo', 'pid=,ppid=,command='], { stdin: 'ignore', forceKillAfter: '1 second' }))
    const output = yield* ps.stdout.pipe(
      Stream.decodeText(),
      Stream.runFold(
        () => '',
        (all, chunk) => all + chunk,
      ),
    )
    yield* ps.exitCode
    return output.split('\n').filter(line => line.includes(script))
  })

const assertRefused = (error: PortalsError | { readonly _tag: string }, reason: PortalRefusedReason) => {
  if (error._tag !== 'PortalRefused') throw new Error(`expected PortalRefused, got ${error._tag}`)
  assert.strictEqual((error as PortalsError & { reason: PortalRefusedReason }).reason, reason)
}

interface ScenarioOptions {
  /** Overrides `portals.publish.command`; the default runs the fixture script with the portal's target. */
  readonly command?: string | undefined
}

const scenario = (title: string, body: (kernel: KernelShape, script: string) => Effect.Effect<void, unknown>, options: ScenarioOptions = {}) =>
  it.effect(
    title,
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem
        const path = yield* Path.Path
        const directory = yield* fs.makeTempDirectoryScoped()
        const script = path.join(directory, 'fake-tunnel.mjs')
        yield* fs.writeFileString(script, tunnelScript)
        yield* TestClock.setTime(1_000_000)
        yield* Effect.gen(function* () {
          const kernel = yield* makeKernel(
            [threadsPlugin, portalsPlugin({ owner: alice.participant, publish: { command: options.command ?? `"${process.execPath}" "${script}" {url}` } })],
            {
              approvalIssuer,
            },
          )
          yield* body(kernel, script)
        }).pipe(Effect.provide(node({ filename: path.join(directory, 'publish.db') })))
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
    15_000, // a real child process is spawned and the operating system is asked about it
  )

describe('portals.publish', () => {
  scenario('exposes a portal through the tunnel command, and close stops the tunnel', (kernel, script) =>
    Effect.gen(function* () {
      const port = yield* listenerPort
      const thread = yield* kernel.invoke(threadsCreate, { title: 'Fix login' }).pipe(withInvocation(alice))
      const portal = yield* kernel.invoke(portalsOpen, { thread: thread.id, port }).pipe(withInvocation(alice))
      assert.deepStrictEqual(yield* tunnelProcesses(script), [], 'no tunnel runs before anyone publishes')

      const published = yield* Schema.decodeUnknownEffect(PublishedPortal)(yield* publish(kernel, portal.id))
      assert.strictEqual(published.id, portal.id)
      assert.strictEqual(published.publicUrl, 'https://fake.example/abc', 'the tunnel’s own public URL is recorded on the portal')
      assert.strictEqual((yield* tunnelProcesses(script)).length, 1, 'the tunnel the command started is running')

      const listed = yield* kernel.invoke(portalsList, { thread: thread.id }).pipe(withInvocation(alice))
      assert.isTrue(listed[0] !== undefined && 'publicUrl' in listed[0], 'portals.list shows the public URL')
      assert.strictEqual(listed[0]?.publicUrl, 'https://fake.example/abc')

      const closed = yield* kernel.invoke(portalsClose, { id: portal.id, confirm: true }).pipe(withInvocation(alice))
      assert.strictEqual(closed.status, 'closed')
      assert.isNull(closed.publicUrl, 'a closed portal keeps no public URL')
      assert.deepStrictEqual(yield* tunnelProcesses(script), [], 'closing the portal stops the tunnel process')
    }),
  )
})
