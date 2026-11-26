import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { Effect, FileSystem, Path, Schema, type Scope } from 'effect'
import { runCliIn, scratch, type Scratch, startCli } from './harness.ts'

const live = (name: string, test: () => Effect.Effect<void, unknown, NodeServices.NodeServices | Scope.Scope>, timeout?: number) =>
  it.live(name, () => test().pipe(Effect.scoped, Effect.provide(NodeServices.layer), Effect.orDie), timeout)

/** The client's own installation token: wrong for the server, so `--remote-url` must fail where `--server` succeeds. */
const clientToken = 'client-installation-token'
const clientEnv = { MAOCODE_SECRET_CLIENT_OWN: clientToken }

/** A fresh client home whose secret store is the plain 0600 file (never this machine's keyring) and whose own server
 * token is a value the remote server does not accept: `--server` must use the paired server's token instead. */
const clientHome = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const dirs = yield* scratch
  yield* fs.writeFileString(
    path.join(dirs.home, 'config.json'),
    JSON.stringify(
      {
        server: { tokens: [{ token: 'secret:CLIENT_OWN', participant: { id: 'local', kind: 'human' } }] },
        plugins: { builtin: { 'secret-stores': { config: { writeTo: 'file' } } } },
      },
      null,
      2,
    ),
  )
  return dirs
})

/** The server home, and the address it bound with its own minted owner credential. */
const serving = (dirs: Scratch) => startCli({ home: dirs.home, project: dirs.project, args: ['serve', '--port', '0'] })

const mao = (dirs: Scratch, args: ReadonlyArray<string>, env: Readonly<Record<string, string>> = {}) =>
  runCliIn({ home: dirs.home, project: dirs.project, args, env: { ...clientEnv, ...env } })

const Servers = Schema.fromJsonString(Schema.Struct({ servers: Schema.Array(Schema.Struct({ name: Schema.String, url: Schema.String })) }))
const Status = Schema.fromJsonString(Schema.Struct({ profile: Schema.String, home: Schema.String, project: Schema.NullOr(Schema.String) }))

/** The one-time code `mao web login` prints; the link itself stays out of the logs. */
const codeIn = (output: string): string => {
  const match = /#login=([A-Za-z0-9_-]{20,})/u.exec(output)
  assert.isDefined(match, `a login link is printed: ${output}`)
  return match?.[1] ?? ''
}

describe('mao servers: pairing a remote serve instead of hand-building a home', () => {
  live(
    'add stores the redeemed token in the secret store, list prints the servers, --server calls with that token, remove forgets both',
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem
        const path = yield* Path.Path
        const server = yield* scratch
        const client = yield* clientHome
        const remote = yield* serving(server)
        const url = yield* remote.nextLine
        yield* Effect.addFinalizer(() => remote.stop)

        // The server mints the one-use link itself, exactly as the trial's operator had to run by hand.
        const login = yield* mao(server, ['web', 'login', '--json'])
        assert.isTrue(login.success, login.output)
        const code = codeIn(login.stdout)
        assert.include(login.stdout, '#login=')

        const paired = yield* mao(client, ['servers', 'add', 'vps', url, '--code', code])
        assert.isTrue(paired.success, paired.output)
        assert.include(paired.stdout, 'paired vps')
        assert.include(paired.output, 'secret:SERVER_VPS')
        assert.notInclude(paired.output, code, 'the one-time code is never echoed back')
        // The token was written through the secret store, and no output printed its value.
        const stored = yield* fs.readFileString(path.join(client.home, 'secrets', 'store.json'))
        assert.include(stored, 'SERVER_VPS')
        const token = /"SERVER_VPS"\s*:\s*"([^"]+)"/u.exec(stored)?.[1] ?? ''
        assert.isAbove(token.length, 20)
        assert.notInclude(paired.output, token, 'the session token never appears in output')
        assert.notInclude(login.output, token)

        const listed = yield* mao(client, ['servers', 'list', '--json'])
        assert.isTrue(listed.success, listed.output)
        assert.deepStrictEqual(Schema.decodeUnknownSync(Servers)(listed.stdout).servers, [{ name: 'vps', url }])

        // The bug the trial hit: a home that already has its own token would send that one to another host. `--server`
        // must send the paired server's token instead; `--remote-url` from this home sends the wrong one and is refused.
        const here = yield* mao(client, ['status', '--server', 'vps', '--json'])
        assert.isTrue(here.success, here.output)
        const status = Schema.decodeUnknownSync(Status)(here.stdout)
        assert.strictEqual(status.home, server.home)
        assert.strictEqual(status.profile, 'server')
        const wrongToken = yield* mao(client, ['status', '--remote-url', url, '--json'])
        assert.isFalse(wrongToken.success, 'the client installation token is not the server’s')
        assert.include(wrongToken.failure?.message ?? '', '401')

        // A generated command and a hand-written one both take it.
        assert.isTrue((yield* mao(client, ['threads', 'list', '--server', 'vps'])).success)
        const created = yield* mao(client, ['threads', 'new', 'paired thread', '--server', 'vps', '--json'])
        assert.isTrue(created.success, created.output)

        // A generated command whose input field is named `server` keeps that flag (as `--server-value`, beside the
        // paired-server alias): the whole tree must still build.
        const webOpen = yield* mao(client, ['web', 'open', '--help'])
        assert.isTrue(webOpen.success, webOpen.output)
        assert.include(webOpen.stdout, '--server-value')
        assert.include(webOpen.stdout, '--remote-url')

        const removed = yield* mao(client, ['servers', 'remove', 'vps', '--yes'])
        assert.isTrue(removed.success, removed.output)
        assert.deepStrictEqual(Schema.decodeUnknownSync(Servers)((yield* mao(client, ['servers', 'list', '--json'])).stdout).servers, [])
        const gone = yield* mao(client, ['servers', 'list'])
        assert.include(gone.stdout, 'no server paired')
        const unknown = yield* mao(client, ['status', '--server', 'vps'])
        assert.isFalse(unknown.success)
        assert.include(unknown.failure?.message ?? '', 'no server is named vps')
        assert.include(unknown.failure?.hint ?? '', 'mao servers add')
      }),
    // Two `mao serve`-sized boots (one server, the owner minting), then ten CLI boots on two fresh homes.
    180_000,
  )

  live(
    'add rejects a bad code and refuses an unknown name, leaving no server behind',
    () =>
      Effect.gen(function* () {
        const client = yield* clientHome
        const server = yield* scratch
        const remote = yield* serving(server)
        const url = yield* remote.nextLine
        yield* Effect.addFinalizer(() => remote.stop)

        const refused = yield* mao(client, ['servers', 'add', 'bad', url, '--code', 'not-a-real-code'])
        assert.isFalse(refused.success)
        assert.include(refused.failure?.message ?? '', 'refused the code')
        assert.include(refused.failure?.hint ?? '', 'mao web login')
        const listed = yield* mao(client, ['servers', 'list', '--json'])
        assert.deepStrictEqual(Schema.decodeUnknownSync(Servers)(listed.stdout).servers, [])

        const noCode = yield* mao(client, ['servers', 'add', 'bad', url])
        assert.isFalse(noCode.success)
        assert.include(noCode.failure?.message ?? '', 'no one-time code')
        const unknown = yield* mao(client, ['servers', 'remove', 'nope', '--yes'])
        assert.isFalse(unknown.success)
        assert.include(unknown.failure?.message ?? '', 'no server is named nope')
      }),
    // One server boot, then four CLI boots.
    120_000,
  )
})
