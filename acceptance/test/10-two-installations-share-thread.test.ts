import { assert, describe, it } from '@effect/vitest'
import { node } from '@maocode/storage-sqlite/node'
import { Context, Effect, Layer, Path, Schema } from 'effect'
import { SqlClient } from 'effect/sql'
import { spawnLongRunning } from './support/processes.ts'
import { buildCli, freePort, installation, mao, maoOk, platform } from './support/installation.ts'

const MessagePage = Schema.Struct({
  messages: Schema.Array(
    Schema.Struct({
      seq: Schema.Number,
      author: Schema.Struct({ id: Schema.String }),
      parts: Schema.Array(Schema.Unknown),
    }),
  ),
})

const Created = Schema.Struct({ did: Schema.String })

/** Message rows in one installation's own database file, read through a separate connection. */
const messageRowsIn = (databasePath: string) =>
  Effect.gen(function* () {
    const context = yield* Layer.build(node({ filename: databasePath }))
    const sql = Context.get(context, SqlClient.SqlClient)
    return yield* sql<{ readonly seq: number }>`SELECT seq FROM messages ORDER BY seq`
  }).pipe(Effect.scoped, Effect.orDie)

const tokenA = 'installation-a-token'
const tokenB = 'installation-b-token'
const secretA = { MAOCODE_SECRET_A: tokenA }
const secretB = { MAOCODE_SECRET_B: tokenB }

const configOf = (port: number, alias: 'A' | 'B', participant: { readonly id: string; readonly kind: 'human' }) => ({
  server: { host: '127.0.0.1', port, tokens: [{ token: `secret:${alias}`, participant }] },
  federation: { enabled: true, publicUrl: `http://127.0.0.1:${port}` },
  participant,
})

describe('criterion 10: two installations share one thread without merging databases', () => {
  it.live(
    'two `mao serve` installations: `mao share`/`mao accept` hand bob a thread, he posts and watches it over signed HTTP, only A stores it, revocation cuts him off',
    () =>
      Effect.gen(function* () {
        const path = yield* Path.Path
        const cli = yield* buildCli
        const a = yield* installation()
        const b = yield* installation()
        const portA = yield* freePort
        const portB = yield* freePort
        const alice = { id: 'alice', kind: 'human' as const }
        yield* a.writeConfig(configOf(portA, 'A', alice))
        yield* b.writeConfig(configOf(portB, 'B', { id: 'local', kind: 'human' }))

        // Each installation is its own `mao serve` process: own SQLite file, own key, own port.
        const servedA = yield* spawnLongRunning('node', [cli, 'serve'], { cwd: a.project, env: { ...a.env, ...secretA } })
        const servedB = yield* spawnLongRunning('node', [cli, 'serve'], { cwd: b.project, env: { ...b.env, ...secretB } })
        const urlA = yield* servedA.waitFor(/^http:\/\//)
        yield* servedB.waitFor(/^http:\/\//)
        assert.notStrictEqual(portA, portB)

        const identityA = (yield* maoOk(cli, a, ['federation', 'id'], secretA)).stdout.trim().split('\n')[0] ?? ''
        const identityB = (yield* maoOk(cli, b, ['federation', 'id'], secretB)).stdout.trim().split('\n')[0] ?? ''
        assert.match(identityA, /^did:key:z/)
        assert.match(identityB, /^did:key:z/)
        assert.notStrictEqual(identityA, identityB, 'independent installations, independent keys')

        const thread = (yield* maoOk(cli, a, ['threads', 'new', 'cross-installation design review'], secretA)).stdout.trim().split('\n')[0] ?? ''
        assert.isNotEmpty(thread)

        // Bob's participant key lives on B; the invitation names its did.
        const created = yield* maoOk(cli, b, ['op', 'run', 'identities.ensure', '{"name":"bob"}'], secretB)
        const bob = yield* Schema.decodeUnknownEffect(Schema.fromJsonString(Created))(created.stdout.trim())
        // Local calls on B now run as bob: the capability is checked against the authenticated participant id.
        yield* b.writeConfig(configOf(portB, 'B', { id: bob.did, kind: 'human' }))

        const shared = yield* maoOk(cli, a, ['share', thread, '--with', bob.did], secretA)
        const invitation = shared.stdout.trim().split('\n')[0] ?? ''
        assert.include(invitation, 'mao://', 'the invitation is JSON naming the owner-keyed resource')
        const accepted = yield* maoOk(cli, b, ['accept', invitation], secretB)
        assert.include(accepted.stdout, 'mao://')

        const remote = yield* maoOk(cli, b, ['threads', 'remote', 'list'], secretB)
        assert.include(remote.stdout, 'mao://')
        assert.include(remote.stdout, urlA, 'the current host is the address A published')

        const resource = `mao://${identityA.slice('did:key:'.length)}/thread/${thread}`
        assert.include(invitation, resource)

        // Bob posts to A's thread from his own installation: A, the single writer, assigns seq.
        const fromBob = yield* maoOk(
          cli,
          b,
          ['op', 'run', 'messages.send', JSON.stringify({ thread: resource, parts: [{ _tag: 'Text', text: 'agreed, I will add it' }] })],
          secretB,
        )
        assert.include(fromBob.stdout, '"seq": 1')
        assert.include(fromBob.stdout, bob.did, 'provenance names bob at the host')

        // A replies locally; both read the same page through A's contract.
        yield* maoOk(
          cli,
          a,
          ['op', 'run', 'messages.send', JSON.stringify({ thread: resource, parts: [{ _tag: 'Text', text: 'the schema needs a version field' }] })],
          secretA,
        )
        const readByA = yield* maoOk(cli, a, ['op', 'run', 'messages.list', JSON.stringify({ thread: resource })], secretA)
        const readByB = yield* maoOk(cli, b, ['op', 'run', 'messages.list', JSON.stringify({ thread: resource })], secretB)
        const pageA = yield* Schema.decodeUnknownEffect(Schema.fromJsonString(MessagePage))(readByA.stdout.trim())
        const pageB = yield* Schema.decodeUnknownEffect(Schema.fromJsonString(MessagePage))(readByB.stdout.trim())
        assert.deepStrictEqual(
          pageA.messages.map(message => [message.seq, message.author.id]),
          [
            [1, bob.did],
            [2, alice.id],
          ],
          'A, the single writer, assigned seq for both',
        )
        assert.deepStrictEqual(
          pageB.messages.map(message => message.seq),
          [1, 2],
          'B sees the same thread through A',
        )

        // No merge: the messages exist only in A's file.
        const databaseOf = (home: string) => path.join(home, 'data', 'maocode.sqlite')
        assert.deepStrictEqual(
          (yield* messageRowsIn(databaseOf(a.home))).map(row => row.seq),
          [1, 2],
        )
        assert.deepStrictEqual(yield* messageRowsIn(databaseOf(b.home)), [])

        // Revocation: A revokes bob's capability; the host refuses his next call.
        const parsed = yield* Schema.decodeUnknownEffect(
          Schema.fromJsonString(Schema.Struct({ capability: Schema.Struct({ capability: Schema.Struct({ id: Schema.String }) }) })),
        )(invitation)
        yield* maoOk(cli, a, ['op', 'run', 'capabilities.revoke', JSON.stringify({ resource, capabilityId: parsed.capability.capability.id })], secretA)
        const denied = yield* mao(
          cli,
          b,
          ['op', 'run', 'messages.send', JSON.stringify({ thread: resource, parts: [{ _tag: 'Text', text: 'one more thing' }] })],
          secretB,
        )
        assert.notStrictEqual(denied.exitCode, 0, 'the revoked capability is refused')
        assert.include(`${denied.stdout}\n${denied.stderr}`, 'capability')
        assert.strictEqual((yield* messageRowsIn(databaseOf(a.home))).length, 2, 'the refused call wrote nothing')
      }).pipe(Effect.scoped, Effect.provide(platform)),
    // Two server processes, a key per installation, and ten short CLI calls on two homes.
    30_000,
  )
})
