import * as NodeServices from '@effect/platform-node/NodeServices'
import * as NodeSocketServer from '@effect/platform-node/NodeSocketServer'
import { assert, describe, it } from '@effect/vitest'
import { serveRelay } from '@maocode/relay/node'
import { Effect, FileSystem, Path, Queue, Schema, Stream } from 'effect'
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

/** The one message B seeds: a phrase no other file, log line or relay frame carries by accident. */
const marker = 'seeded on B, read from A over one relay'

/** B is the person at the served installation, A the one reading: two participant ids only one side has. */
const ownerOfB = 'owner-b'

/** The slice of `mao threads messages --json` this test reads, decoded rather than asserted. */
const Page = Schema.Struct({
  messages: Schema.Array(
    Schema.Struct({
      thread: Schema.String,
      author: Schema.Struct({ id: Schema.String }),
      parts: Schema.Array(Schema.Struct({ _tag: Schema.String, text: Schema.optionalKey(Schema.String) })),
    }),
  ),
})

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
    'B publishes the relay address `relay status` prints, A pairs with it there and reads the thread B shared',
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem
        const path = yield* Path.Path
        const root = yield* fs.makeTempDirectoryScoped({ prefix: 'maocode-relay-serve-peer-' })
        /** Every frame the loopback relay forwarded, as the relay itself can read it. */
        const frames: Array<{ readonly from: 'host' | 'client'; readonly text: string }> = []
        const relay = yield* serveRelay({ tap: frame => frames.push(frame) })
        const a = yield* installationOf({
          root,
          name: 'a',
          relayUrl: relay.wsUrl,
          publicUrl: `http://127.0.0.1:${yield* freePort}`,
          port: yield* freePort,
          participant: { id: 'local', kind: 'human' },
        })
        const b = yield* installationOf({
          root,
          name: 'b',
          relayUrl: relay.wsUrl,
          publicUrl: `http://127.0.0.1:${yield* freePort}`,
          port: yield* freePort,
          participant: { id: ownerOfB, kind: 'human' },
        })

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
            participant: { id: ownerOfB, kind: 'human' },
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

        // B's own record names the relay address, and nothing else: this installation published no direct URL.
        const identityB = yield* mao({ installation: b, args: ['federation', 'id'] })
        assert.strictEqual(identityB.exitCode, 0, identityB.stderr)
        const [didB, recordUrlB] = identityB.stdout.trim().split('\n')
        assert.match(didB ?? '', /^did:key:z[1-9A-HJ-NP-Za-km-z]+$/)
        assert.strictEqual(recordUrlB, peerUrl, 'B publishes the relay address, not its loopback transport')

        // The seeded resource: a thread on B, one message carrying a marker only B's store holds.
        const created = yield* mao({ installation: b, args: ['threads', 'new', 'behind one relay'] })
        assert.strictEqual(created.exitCode, 0, created.stderr)
        const threadId = created.stdout.split('\n')[0] ?? assert.fail(created.stdout)
        const sent = yield* mao({ installation: b, args: ['threads', 'send', threadId, marker] })
        assert.strictEqual(sent.exitCode, 0, sent.stderr)

        // A grants nothing to B; B grants A's participant a read of its thread, handed over as an invitation.
        const ensured = yield* mao({ installation: a, args: ['ops', 'run', 'identities.ensure', '{"name":"local"}'] })
        assert.strictEqual(ensured.exitCode, 0, ensured.stderr)
        const participantOfA = /"did":\s*"([^"]+)"/.exec(ensured.stdout)?.[1] ?? assert.fail(ensured.stdout)
        const shared = yield* mao({ installation: b, args: ['share', threadId, '--with', participantOfA] })
        assert.strictEqual(shared.exitCode, 0, shared.stderr)
        const invitation = shared.stdout.split('\n')[0] ?? assert.fail(shared.stdout)
        const accepted = yield* mao({ installation: a, args: ['accept', invitation] })
        assert.strictEqual(accepted.exitCode, 0, accepted.stderr)
        const [resource, acceptedUrl] = accepted.stdout.trim().split('\n')
        assert.match(resource ?? '', /^mao:\/\/[1-9A-HJ-NP-Za-km-z]+\/thread\/[0-9a-f-]{36}$/)
        assert.strictEqual(acceptedUrl, peerUrl, 'the invitation A stored names the relay address it can reach')

        // The read itself: A's own installation has no route to B, so this exchange only happens through the relay.
        const framesBefore = frames.length
        const clientsBefore = (yield* relay.connections).client
        const read = yield* mao({ installation: a, args: ['threads', 'messages', resource ?? '', '--json'] })
        assert.strictEqual(read.exitCode, 0, read.stderr)
        const page = Schema.decodeUnknownSync(Schema.fromJsonString(Page))(read.stdout)
        const messages = page.messages
        assert.deepStrictEqual(
          messages.map(message => [message.thread, message.author.id, message.parts]),
          [[resource, ownerOfB, [{ _tag: 'Text', text: marker }]]],
          "A reads B's seeded message under the resource id, written by B's own participant",
        )
        assert.isAbove(frames.length, framesBefore, 'the relay carried the exchange')
        assert.isAbove((yield* relay.connections).client, clientsBefore, 'A opened a fresh relay channel to read it')
        assert.isAbove(yield* relay.rooms, 0)
        assert.notInclude(frames.map(frame => frame.text).join('\n'), marker, 'the relay forwards ciphertext only')

        // A's side stays a reader: the resource is still hosted on B and A stored no thread of its own.
        const resolved = yield* mao({ installation: a, args: ['ops', 'run', 'resources.resolve', JSON.stringify({ resource: resource ?? '' })] })
        assert.strictEqual(resolved.exitCode, 0, resolved.stderr)
        assert.match(resolved.stdout, /"_tag":\s*"Remote"/)
        assert.include(resolved.stdout, didB ?? 'missing B did', 'A resolves the resource to B, not to a local copy')
        const local = yield* mao({ installation: a, args: ['threads', 'show', threadId] })
        assert.notStrictEqual(local.exitCode, 0, 'the read added no local copy of the thread')
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
    // Two `mao serve` processes from source and eight CLI processes, each booting a runtime on its own home (~45 s).
    120_000,
  )
})
