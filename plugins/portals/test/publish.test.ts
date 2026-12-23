import { makeKernelWithBus } from '@notrecode/events-bus/testing'
import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { type ApprovalIssuerShape, makeApprovalIssuer, withApproval } from '@notrecode/kernel/approval'
import { type InvokeError } from '@notrecode/kernel/errors'
import { type Invocation, withInvocation } from '@notrecode/kernel/invocation'
import { type KernelShape } from '@notrecode/kernel/kernel-service'
import { human } from '@notrecode/kernel-test/invocation'
import { SqlitePlatform } from '@notrecode/storage/platform-sqlite'
import { threadsPlugin } from '@notrecode/threads'
import { threadsCreate } from '@notrecode/threads/contracts'
import { makeNodeHttpServer } from '@notrecode/transport'
import { ChildProcess, ChildProcessSpawner } from 'effect/process'
import { Effect, FileSystem, Path, Stream, type Scope } from 'effect'
import { HttpServer } from 'effect/http'
import { TestClock } from 'effect/testing'
import {
  type PortalsError,
  type PortalRefusedReason,
  portalsAudit,
  portalsClose,
  portalsList,
  portalsOpen,
  portalsPlugin,
  portalsPublish,
  portalsUnpublish,
} from '../src/index.ts'

/**
 * Public links (`portals.publish`): a configured tunnel command exposes an open portal at a public URL, the URL is
 * recorded on the portal and in the audit trail, and `portals.unpublish` or `portals.close` stops the tunnel again.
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

/** A publication is a person's decision: the kernel only admits it with a grant from its own issuer. */
const publish = (kernel: KernelShape, who: Invocation, id: string) => {
  const input = { id, confirm: true as const }
  return kernel
    .invoke(portalsPublish, input)
    .pipe(withInvocation(who), withApproval(approvalIssuer.issue({ operationId: portalsPublish.id, input, by: who.participant.id })))
}

/** Every process whose command line names the fixture: the tunnel, seen from the operating system. A non-exec `sh -c` wrapper (dash on Linux) is not a second tunnel. */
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

    return output.split('\n').filter(line => line.includes(script) && !/\bsh -c /.test(line))
  })

const assertRefused = (error: PortalsError | InvokeError, reason: PortalRefusedReason) => {
  if (error._tag !== 'PortalRefused') throw new Error(`expected PortalRefused, got ${error._tag}`)
  assert.strictEqual(error.reason, reason)
  assert.isTrue(error.hint.length > 0, 'every refusal carries a recovery path')
  return error
}

interface ScenarioOptions {
  /** Omit `portals.publish.command`, the default installation: public links are off. */
  readonly off?: true
}

const scenario = (
  title: string,
  body: (kernel: KernelShape, script: string) => Effect.Effect<void, unknown, ChildProcessSpawner.ChildProcessSpawner | Scope.Scope>,
  options: ScenarioOptions = {},
) =>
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
          const kernel = yield* makeKernelWithBus(
            [
              threadsPlugin,
              portalsPlugin(
                options.off === true
                  ? { owner: alice.participant }
                  : { owner: alice.participant, publish: { command: `"${process.execPath}" "${script}" {url}` } },
              ),
            ],
            { approvalIssuer },
          )
          yield* body(kernel, script)
        }).pipe(Effect.provide(SqlitePlatform.node({ filename: path.join(directory, 'publish.db') })))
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

      const published = yield* publish(kernel, alice, portal.id)
      assert.strictEqual(published.id, portal.id)
      assert.strictEqual(published.publicUrl, 'https://fake.example/abc', 'the tunnel’s own public URL is recorded on the portal')
      assert.strictEqual((yield* tunnelProcesses(script)).length, 1, 'the tunnel the command started is running')

      const listed = yield* kernel.invoke(portalsList, { thread: thread.id }).pipe(withInvocation(alice))
      assert.strictEqual(listed[0]?.publicUrl, 'https://fake.example/abc', 'portals.list shows the public URL')
      const audit = yield* kernel.invoke(portalsAudit, { thread: thread.id }).pipe(withInvocation(alice))
      assert.strictEqual(audit[0]?.kind, 'published', 'the audit trail records the publication')

      const closed = yield* kernel.invoke(portalsClose, { id: portal.id, confirm: true }).pipe(withInvocation(alice))
      assert.strictEqual(closed.status, 'closed')
      assert.isNull(closed.publicUrl, 'a closed portal keeps no public URL')
      assert.deepStrictEqual(yield* tunnelProcesses(script), [], 'closing the portal stops the tunnel process')
    }),
  )

  scenario('unpublish stops the tunnel and leaves the portal open for its thread', (kernel, script) =>
    Effect.gen(function* () {
      const port = yield* listenerPort
      const thread = yield* kernel.invoke(threadsCreate, { title: 'Fix login' }).pipe(withInvocation(alice))
      const portal = yield* kernel.invoke(portalsOpen, { thread: thread.id, port }).pipe(withInvocation(alice))
      yield* publish(kernel, alice, portal.id)

      const unpublished = yield* kernel.invoke(portalsUnpublish, { id: portal.id, confirm: true }).pipe(withInvocation(alice))
      assert.strictEqual(unpublished.status, 'open', 'the portal itself stays open')
      assert.isNull(unpublished.publicUrl)
      assert.deepStrictEqual(yield* tunnelProcesses(script), [], 'unpublishing stops the tunnel process')
      const audit = yield* kernel.invoke(portalsAudit, { thread: thread.id }).pipe(withInvocation(alice))
      assert.strictEqual(audit[0]?.kind, 'unpublished', 'the audit trail records it')

      // The portal is publishable again: the tunnel map forgot the old child.
      const again = yield* publish(kernel, alice, portal.id)
      assert.strictEqual(again.publicUrl, 'https://fake.example/abc')
      assert.strictEqual((yield* tunnelProcesses(script)).length, 1)
      yield* kernel.invoke(portalsUnpublish, { id: portal.id, confirm: true }).pipe(withInvocation(alice))
    }),
  )

  scenario(
    'off until portals.publish.command is set',
    kernel =>
      Effect.gen(function* () {
        const port = yield* listenerPort
        const thread = yield* kernel.invoke(threadsCreate, { title: 'Fix login' }).pipe(withInvocation(alice))
        const portal = yield* kernel.invoke(portalsOpen, { thread: thread.id, port }).pipe(withInvocation(alice))
        const refused = yield* Effect.flip(publish(kernel, alice, portal.id))
        assert.include(assertRefused(refused, 'invalid').message, 'portals.publish.command')
      }),
    { off: true },
  )
})
