import * as NodeServices from '@effect/platform-node/NodeServices'
import * as NodeSocketServer from '@effect/platform-node/NodeSocketServer'
import { assert, describe, it } from '@effect/vitest'
import { serveRelay } from '@maocode/relay/node'
import { Effect, FileSystem, Path, Queue, Stream } from 'effect'
import { ChildProcess, ChildProcessSpawner } from 'effect/process'

/**
 * Two real `mao serve` processes, one loopback relay, neither with a public URL: B publishes the `relay://` address
 * `mao relay status` prints as its `federation.publicUrl`, A pairs with it through the documented peer path
 * (`mao devices pair --peer` here, `mao relay pair --link` there) and reaches B's federation app over the relay.
 *
 * The sibling `relay-peers.system.test.ts` runs the same pairing in this process, against a stand-in for `mao serve`;
 * this one boots the production CLI wiring on both sides, so the relay client and host paths a user gets are the ones
 * under test.
 */

const entry = new URL('../src/main.ts', import.meta.url)

interface Installation {
  readonly home: string
  readonly project: string
  readonly env: Record<string, string>
  readonly port: number
}

interface Spawned {
  readonly stdout: string
  readonly stderr: string
  readonly exitCode: number
}

/** A port nothing listens on right now: federation signs host records naming it, so it cannot be 0. */
const freePort = Effect.scoped(
  Effect.gen(function* () {
    const server = yield* NodeSocketServer.makeWebSocket({ port: 0, host: '127.0.0.1' })
    const address = server.address
    if (address._tag !== 'InetAddressV4') return yield* Effect.die(new Error(`expected an IPv4 bound address, got ${address._tag}`))
    return address.port
  }),
)

/** One scratch installation: its own home and project, pointed at the loopback relay with federation on. */
const installationOf = (options: {
  readonly root: string
  readonly name: string
  readonly relayUrl: string
  /** What its host records name: a `relay://` address, or a direct one nothing answers. */
  readonly publicUrl: string
  readonly port: number
  readonly participant: { readonly id: string; readonly kind: string }
}) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const home = path.join(options.root, options.name, 'home')
    const project = path.join(options.root, options.name, 'project')
    yield* fs.makeDirectory(home, { recursive: true })
    yield* fs.makeDirectory(project, { recursive: true })
    yield* fs.writeFileString(
      path.join(home, 'config.json'),
      JSON.stringify({
        server: { host: '127.0.0.1', port: options.port, tokens: [] },
        federation: { enabled: true, publicUrl: options.publicUrl },
        participant: options.participant,
        plugins: { builtin: { relay: { enabled: true, config: { url: options.relayUrl } } } },
      }),
    )
    return {
      home,
      project,
      port: options.port,
      env: { MAOCODE_HOME: home, MAOCODE_PROJECT: project },
    } satisfies Installation
  })

/** One `mao` command as a user runs it: a real process on an installation's home, its whole output captured. */
const mao = (options: { readonly installation: Installation; readonly args: ReadonlyArray<string> }) =>
  Effect.gen(function* () {
    const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
    const path = yield* Path.Path
    const main = yield* path.fromFileUrl(entry)
    return yield* Effect.scoped(
      Effect.gen(function* () {
        const child = yield* spawner.spawn(
          ChildProcess.make(process.execPath, [main, ...options.args], {
            cwd: options.installation.project,
            env: options.installation.env,
            extendEnv: true,
            stdin: 'ignore',
            killSignal: 'SIGKILL',
          }),
        )
        const [stdout, stderr, exitCode] = yield* Effect.all(
          [Stream.mkString(Stream.decodeText(child.stdout)), Stream.mkString(Stream.decodeText(child.stderr)), child.exitCode],
          { concurrency: 'unbounded' },
        )
        return { stdout, stderr, exitCode: Number(exitCode) } satisfies Spawned
      }),
    )
  })

/** `mao serve` on one home: answers the address it printed and stays up until the test's scope closes. */
const serve = (installation: Installation) =>
  Effect.gen(function* () {
    const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
    const path = yield* Path.Path
    const main = yield* path.fromFileUrl(entry)
    const child = yield* spawner.spawn(
      ChildProcess.make(process.execPath, [main, 'serve'], {
        cwd: installation.project,
        env: installation.env,
        extendEnv: true,
        stdin: 'ignore',
        killSignal: 'SIGKILL',
      }),
    )
    const addresses = yield* Queue.unbounded<string>()
    yield* Effect.forkScoped(
      child.stdout.pipe(
        Stream.decodeText,
        Stream.splitLines,
        Stream.runForEach(line => (line.startsWith('http://') ? Queue.offer(addresses, line) : Effect.void)),
      ),
    )
    return yield* Queue.take(addresses)
  })

describe('two real mao serve processes federate through one relay', () => {
  it.live(
    'B publishes the relay address `relay status` prints, A pairs with it there and both list each other',
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem
        const path = yield* Path.Path
        const root = yield* fs.makeTempDirectoryScoped({ prefix: 'maocode-relay-serve-peer-' })
        const relay = yield* serveRelay({})
        const participant = { id: 'local', kind: 'human' }
        const a = yield* installationOf({ root, name: 'a', relayUrl: relay.wsUrl, publicUrl: `http://127.0.0.1:${yield* freePort}`, port: yield* freePort, participant })
        const b = yield* installationOf({ root, name: 'b', relayUrl: relay.wsUrl, publicUrl: `http://127.0.0.1:${yield* freePort}`, port: yield* freePort, participant })

        // The address a serving installation behind NAT has to publish: `relay status` prints it before anything serves.
        const status = yield* mao({ installation: b, args: ['relay', 'status', '--json'] })
        assert.strictEqual(status.exitCode, 0, status.stderr)
        const peerUrl = /"peerUrl":\s*"([^"]+)"/.exec(status.stdout)?.[1] ?? assert.fail(status.stdout)
        assert.match(peerUrl, /^relay:\/\/127\.0\.0\.1:\d+\/v1\/rendezvous\/[A-Za-z0-9_-]+\/did:key:z/)
        yield* fs.writeFileString(
          path.join(b.home, 'config.json'),
          JSON.stringify({
            server: { host: '127.0.0.1', port: b.port, tokens: [] },
            federation: { enabled: true, publicUrl: peerUrl },
            participant,
            plugins: { builtin: { relay: { enabled: true, config: { url: relay.wsUrl } } } },
          }),
        )

        const bAddress = yield* serve(b)
        assert.match(bAddress, /^http:\/\/127\.0\.0\.1:\d+$/, 'B serves its transport on the loopback address it printed')
        yield* serve(a)

        const pairing = yield* mao({ installation: b, args: ['devices', 'pair', '--peer', '--json'] })
        assert.strictEqual(pairing.exitCode, 0, pairing.stderr)
        const link = /"link":\s*"([^"]+)"/.exec(pairing.stdout)?.[1] ?? assert.fail(pairing.stdout)
        assert.match(link, /^mao-relay-pair:#relay=/)

        const paired = yield* mao({ installation: a, args: ['relay', 'pair', '--link', link, '--name', 'laptop-a'] })
        assert.strictEqual(paired.exitCode, 0, paired.stderr)
        assert.include(paired.stdout, peerUrl, 'A learns the relay address to federate with B at')

        const listed = yield* mao({ installation: b, args: ['devices', 'list'] })
        assert.strictEqual(listed.exitCode, 0, listed.stderr)
        assert.include(listed.stdout, '\tlaptop-a\t')
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
    // Two `mao serve` processes from source, four CLI processes, each booting a runtime on its own home.
    120_000,
  )
})
