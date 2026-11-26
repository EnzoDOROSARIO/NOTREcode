import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { Effect, FileSystem, Path, Schema, type Scope } from 'effect'
import { runCliIn, scratch, type Scratch, startCli } from './harness.ts'

const live = (name: string, test: () => Effect.Effect<void, unknown, NodeServices.NodeServices | Scope.Scope>, timeout?: number) =>
  it.live(name, () => test().pipe(Effect.scoped, Effect.provide(NodeServices.layer), Effect.orDie), timeout)

const tokenValue = 'server-token'
const env = { MAOCODE_SECRET_ME: tokenValue }

const ThreadList = Schema.fromJsonString(
  Schema.Struct({
    threads: Schema.Array(Schema.Struct({ id: Schema.String, title: Schema.String, project: Schema.NullOr(Schema.String) })),
  }),
)

/** The server home: one known token, the scripted model the remote turn answers with, and a serve on port 0. */
const serverHome = (script: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const dirs = yield* scratch
    const scriptFile = path.join(dirs.root, 'turns.json')
    yield* fs.writeFileString(scriptFile, script)
    yield* fs.writeFileString(
      path.join(dirs.home, 'config.json'),
      JSON.stringify(
        { server: { tokens: [{ token: 'secret:ME', participant: { id: 'me', kind: 'human' } }], expose: ['@default', 'agent.run', 'agent.events'] } },
        null,
        2,
      ),
    )
    return { dirs, env: { ...env, MAOCODE_SCRIPTED_MODEL: scriptFile } }
  })

/** A client home paired with that server, its own secret store the plain file. */
const clientHome = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const dirs = yield* scratch
  yield* fs.writeFileString(
    path.join(dirs.home, 'config.json'),
    JSON.stringify(
      {
        server: { tokens: [{ token: 'secret:ME', participant: { id: 'me', kind: 'human' } }] },
        plugins: { builtin: { 'secret-stores': { config: { writeTo: 'file' } } } },
      },
      null,
      2,
    ),
  )
  return dirs
})

const mao = (dirs: Scratch, args: ReadonlyArray<string>, extra: Readonly<Record<string, string>> = {}) =>
  runCliIn({ home: dirs.home, project: dirs.project, args, env: { ...env, ...extra } })

const pair = (client: Scratch, server: Scratch, url: string) =>
  Effect.gen(function* () {
    const login = yield* mao(server, ['web', 'login', '--json'])
    assert.isTrue(login.success, login.output)
    const code = /#login=([A-Za-z0-9_-]{20,})/u.exec(login.stdout)?.[1] ?? ''
    assert.notStrictEqual(code, '')
    const added = yield* mao(client, ['servers', 'add', 'vps', url, '--code', code])
    assert.isTrue(added.success, added.output)
  })

describe('mao chat --remote-url / --server: the turn runs on the server, not here', () => {
  live(
    'a new thread and a follow-up turn run there, stream their text back, and record the server’s project',
    () =>
      Effect.gen(function* () {
        const server = yield* serverHome(
          JSON.stringify([{ text: ['Remote answer one.'] }, { text: ['Remote answer two.'] }, { text: ['Remote answer three.'] }]),
        )
        const client = yield* clientHome
        const remote = yield* startCli({ home: server.dirs.home, project: server.dirs.project, args: ['serve', '--port', '0'], env: server.env })
        const url = yield* remote.nextLine
        yield* Effect.addFinalizer(() => remote.stop)
        yield* pair(client, server.dirs, url)

        const first = yield* mao(client, ['chat', 'new', 'say hi', '--server', 'vps', '--yes'], server.env)
        assert.isTrue(first.success, `${first.failure?.message ?? ''}\n${first.failure?.hint ?? ''}\n${first.output}`)
        assert.include(first.stdout, 'Remote answer one.', first.output)
        // The turn did not run in this process: the server owns the thread and its run.
        const listed = yield* mao(client, ['threads', 'list', '--server', 'vps', '--json'], server.env)
        assert.isTrue(listed.success, listed.output)
        const threads = Schema.decodeUnknownSync(ThreadList)(listed.stdout).threads
        const thread = threads.find(entry => entry.title === 'say hi')
        assert.isDefined(thread, 'the remote turn created the thread')
        assert.strictEqual(thread?.project, server.dirs.project, 'the server records its own project, not this machine’s')

        // A follow-up on an existing thread: `chat <thread>` with the same flags, scripted as a second turn.
        const second = yield* mao(client, ['chat', thread?.id ?? '', 'again', '--server', 'vps', '--yes'], server.env)
        assert.isTrue(second.success, second.output)
        assert.include(second.stdout, 'Remote answer two.')

        // `--remote-url` reaches the same server through this installation's own token.
        const viaUrl = yield* mao(client, ['chat', 'new', 'through the url', '--remote-url', url, '--yes'], server.env)
        assert.isTrue(viaUrl.success, viaUrl.output)
        assert.include(viaUrl.stdout, 'Remote answer three.')
      }),
    // One serve (full CLI profile, SQLite, every capability), then a pair and three remote turns over the WebSocket.
    180_000,
  )

  live(
    '--workspace refuses a remote turn instead of silently creating nothing',
    () =>
      Effect.gen(function* () {
        const client = yield* clientHome
        const result = yield* mao(client, ['chat', 'new', 'workspace please', '--server', 'nope', '--workspace'])
        assert.isFalse(result.success)
        assert.include(result.failure?.message ?? '', '--workspace creates the workspace on the machine that runs the turn')
      }),
    // One CLI boot: the refusal happens before any runtime call.
    60_000,
  )
})
