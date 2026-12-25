import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { definePlugin } from '@notrecode/kernel/plugin'
import { type Migration, migrate } from '@notrecode/storage'
import { SqlitePlatform } from '@notrecode/storage/platform-sqlite'
import { ConfigProvider, Context, Effect, FileSystem, Layer, Path, Ref, Stdio, Stream, SubscriptionRef, Terminal } from 'effect'
import { SqlClient } from 'effect/sql'
import { stdioOutput } from '../src/output.ts'
import { type CliRuntimeOptions, withCliRuntime, withCoreRuntime } from '../src/runtime.ts'
import { served } from '../src/served.ts'
import { makeProjectRuntimes } from '../src/shared-server/projects.ts'
import { makeSessionRegistry } from '../src/shared-server/sessions.ts'

/** What `start.ts` provides a command, over a fresh home and project. */
const environment = (dirs: { readonly home: string; readonly project: string }) =>
  Layer.mergeAll(
    NodeServices.layer,
    ConfigProvider.layer(
      ConfigProvider.fromEnv({ env: { HOME: dirs.home, NOTRECODE_HOME: dirs.home, NOTRECODE_PROJECT: dirs.project, NOTRECODE_SHARED_SERVER: 'off' } }),
    ),
    stdioOutput.pipe(Layer.provideMerge(Stdio.layerTest({ stdin: Stream.empty }))),
    Layer.succeed(
      Terminal.Terminal,
      Terminal.make({
        columns: Effect.succeed(80),
        rows: Effect.succeed(24),
        size: Effect.die('not a terminal'),
        readInput: Effect.die('not a terminal'),
        readLine: Effect.die('not a terminal'),
        display: () => Effect.void,
      }),
    ),
  )

/** A plugin of a build: the older one knows the first step, the newer one renames the column the older one reads. */
const notes = (build: 'older' | 'newer') =>
  definePlugin({
    id: 'fixture-notes',
    version: '1.0.0',
    setup: Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient
      const migrations: ReadonlyArray<Migration> = [
        { id: '001-notes', run: Effect.asVoid(sql`CREATE TABLE fixture_notes (body TEXT)`) },
        { id: '002-rename', run: Effect.asVoid(sql`ALTER TABLE fixture_notes RENAME COLUMN body TO content`) },
      ]
      yield* migrate({ plugin: 'fixture-notes', migrations: build === 'older' ? migrations.slice(0, 1) : migrations })

      return []
    }),
  })

const boot = (build: 'older' | 'newer'): CliRuntimeOptions => ({
  capabilities: ['ai-accounts'],
  pluginLoad: 'off',
  recoverRuns: false,
  plugins: [notes(build)],
})

/** What another process sees in the home's database: the fixture plugin's steps and its table's columns. */
const shape = (home: string) =>
  Effect.gen(function* () {
    const path = yield* Path.Path
    const sql = Context.get(yield* Layer.build(SqlitePlatform.node({ filename: path.join(home, 'data', 'notrecode.sqlite') })), SqlClient.SqlClient)
    const steps = yield* sql<{ readonly id: string }>`SELECT id FROM _migrations WHERE plugin = 'fixture-notes' ORDER BY id`
    const columns = yield* sql<{ readonly name: string }>`SELECT name FROM pragma_table_info('fixture_notes')`

    return { steps: steps.map(row => row.id), columns: columns.map(row => row.name) }
  }).pipe(Effect.scoped)

const olderShape = { steps: ['001-notes'], columns: ['body'] }
const newerShape = { steps: ['001-notes', '002-rename'], columns: ['content'] }

/** A home the older build has run on, held by a live `notre serve` (this test process). */
const besideOlderServer = <E, R>(test: (dirs: { readonly home: string; readonly project: string }) => Effect.Effect<void, E, R>) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const root = yield* fs.makeTempDirectoryScoped({ prefix: 'notrecode-database-hold-' })
    const dirs = { home: path.join(root, 'home'), project: path.join(root, 'project') }
    yield* fs.makeDirectory(path.join(dirs.home, 'servers'), { recursive: true })
    yield* fs.makeDirectory(dirs.project, { recursive: true })
    yield* Effect.gen(function* () {
      yield* withCliRuntime(() => Effect.void, boot('older'))
      yield* fs.writeFileString(path.join(dirs.home, 'servers', 'serve.lock'), JSON.stringify({ pid: process.pid }))
      yield* test(dirs)
    }).pipe(Effect.provide(environment(dirs)))
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer))

/**
 * 2026-12-25, scratch home: `notre threads list` of a newer build ran 7 steps on the database an older server was using;
 * with one that renamed a column, that server's own thread list failed. Each test boots real profiles, hence the minute.
 */
describe('a newer notre beside an older live server', () => {
  it.live(
    'stops before its command runs, names the way on, and leaves the database as the server knows it',
    () =>
      besideOlderServer(dirs =>
        Effect.gen(function* () {
          const ran = yield* Ref.make(0)
          const use = () => Ref.update(ran, count => count + 1)
          for (const refused of [
            yield* Effect.flip(withCliRuntime(use, boot('newer'))),
            yield* Effect.flip(withCoreRuntime(use, { pluginLoad: 'off', plugins: [notes('newer')] })),
          ]) {
            assert.match(refused.message, /server was started with another version.*nothing was changed/u)
            assert.match(refused.hint ?? '', /^Run `notre serve --restart`/u)
          }
          assert.strictEqual(yield* Ref.get(ran), 0)
          assert.deepStrictEqual(yield* shape(dirs.home), olderShape)
        }),
      ),
    60_000,
  )

  it.live(
    'tells an agent to use its tools or wait, not to restart the server',
    () =>
      besideOlderServer(() =>
        Effect.gen(function* () {
          const environment = ConfigProvider.fromEnv({ env: { NOTRE_THREAD_ID: 'thread-of-an-agent' } })
          const inItsShell = ConfigProvider.orElse(environment, yield* ConfigProvider.ConfigProvider)
          const refused = yield* withCliRuntime(() => Effect.void, boot('newer')).pipe(
            Effect.provideService(ConfigProvider.ConfigProvider, inItsShell),
            Effect.flip,
          )
          assert.match(refused.hint ?? '', /use the notrecode MCP tool.*restarted by itself/u)
          assert.notMatch(refused.hint ?? '', /serve --restart/u)
        }),
      ),
    60_000,
  )

  it.live(
    'a command with no waiting step runs as before',
    () =>
      besideOlderServer(dirs =>
        Effect.gen(function* () {
          assert.strictEqual(yield* withCliRuntime(() => Effect.succeed('ran'), boot('older')), 'ran')
          assert.deepStrictEqual(yield* shape(dirs.home), olderShape)
        }),
      ),
    60_000,
  )

  it.live(
    'the boot that only reads the token for --remote goes on, and still makes no step',
    () =>
      besideOlderServer(dirs =>
        Effect.gen(function* () {
          const reads = withCoreRuntime(() => Effect.succeed('ran'), { pluginLoad: 'off', secrets: true, plugins: [notes('newer')] })
          assert.strictEqual(yield* reads, 'ran')
          assert.deepStrictEqual(yield* shape(dirs.home), olderShape)
        }),
      ),
    60_000,
  )

  it.live(
    'that boot goes on whichever built-in has a waiting step',
    () =>
      besideOlderServer(dirs =>
        Effect.gen(function* () {
          const path = yield* Path.Path
          const sql = Context.get(yield* Layer.build(SqlitePlatform.node({ filename: path.join(dirs.home, 'data', 'notrecode.sqlite') })), SqlClient.SqlClient)
          const steps = sql<{ readonly plugin: string }>`SELECT plugin FROM _migrations ORDER BY rowid`
          const newest = sql`SELECT max(rowid) FROM _migrations GROUP BY plugin HAVING count(*) > 1`
          // The older server never recorded the newest step: of triggers alone, whose operations goals extends, then of every plugin.
          for (const waiting of [sql`plugin = 'triggers' AND rowid IN (${newest})`, sql`rowid IN (${newest})`]) {
            const all = (yield* steps).length
            yield* sql`DELETE FROM _migrations WHERE ${waiting}`
            const before = yield* steps
            assert.isBelow(before.length, all)
            assert.strictEqual(yield* withCoreRuntime(() => Effect.succeed('ran'), { pluginLoad: 'off', secrets: true }), 'ran')
            assert.deepStrictEqual(yield* steps, before)
          }
        }).pipe(Effect.scoped),
      ),
    60_000,
  )

  it.live(
    'runs its steps in another file, when `sqlite` was changed and the server has not restarted yet',
    () =>
      besideOlderServer(dirs =>
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem
          const path = yield* Path.Path
          const theirs = path.join(dirs.home, 'data', 'notrecode.sqlite')
          yield* served.record({ home: dirs.home, url: 'http://127.0.0.1:7340', sqlite: theirs })
          const setTo = (sqlite: string) => fs.writeFileString(path.join(dirs.home, 'config.json'), JSON.stringify({ sqlite }))

          yield* setTo('elsewhere.sqlite')
          assert.strictEqual(yield* withCliRuntime(() => Effect.succeed('ran'), boot('newer')), 'ran')
          assert.isTrue(yield* fs.exists(path.join(dirs.home, 'data', 'elsewhere.sqlite')))
          assert.deepStrictEqual(yield* shape(dirs.home), olderShape)

          // The server's own file under another name is still the server's.
          yield* fs.symlink(theirs, path.join(dirs.home, 'data', 'linked.sqlite'))
          yield* setTo('linked.sqlite')
          const refused = yield* Effect.flip(withCliRuntime(() => Effect.void, boot('newer')))
          assert.match(refused.message, /nothing was changed/u)
          assert.deepStrictEqual(yield* shape(dirs.home), olderShape)
        }),
      ),
    60_000,
  )

  it.live(
    'runs its steps once no server holds the home',
    () =>
      besideOlderServer(dirs =>
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem
          const path = yield* Path.Path
          yield* fs.remove(path.join(dirs.home, 'servers', 'serve.lock'))
          assert.strictEqual(yield* withCliRuntime(() => Effect.succeed('ran'), boot('newer')), 'ran')
          assert.deepStrictEqual(yield* shape(dirs.home), newerShape)
        }),
      ),
    60_000,
  )

  it.live(
    'the server that takes over runs them, while the older one still holds the home',
    () =>
      besideOlderServer(dirs =>
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem
          const path = yield* Path.Path
          yield* fs.makeDirectory(path.join(dirs.home, 'secrets'), { recursive: true })
          yield* fs.writeFileString(path.join(dirs.home, 'secrets', 'SERVER_OWNER'), 'scratch-token', { mode: 0o600 })
          yield* fs.writeFileString(
            path.join(dirs.home, 'config.json'),
            JSON.stringify({ server: { tokens: [{ token: 'secret:SERVER_OWNER', participant: { id: 'owner', kind: 'human' } }] } }),
          )
          yield* withCliRuntime(() => Effect.void, { ...boot('newer'), mode: 'server', server: { host: '127.0.0.1', port: 0 } })
          assert.deepStrictEqual(yield* shape(dirs.home), newerShape)
        }),
      ),
    60_000,
  )

  it.live(
    'the shared-server daemon refuses the project instead of running the step',
    () =>
      besideOlderServer(dirs =>
        Effect.gen(function* () {
          const path = yield* Path.Path
          const sql = Context.get(yield* Layer.build(SqlitePlatform.node({ filename: path.join(dirs.home, 'data', 'notrecode.sqlite') })), SqlClient.SqlClient)
          // The daemon takes no plugin from a test: the older server is one that never recorded the newest step of threads.
          const threadSteps = sql<{ readonly id: string }>`SELECT id FROM _migrations WHERE plugin = 'threads' ORDER BY rowid`
          const newest = (yield* threadSteps).at(-1)?.id ?? ''
          yield* sql`DELETE FROM _migrations WHERE plugin = 'threads' AND id = ${newest}`
          const before = yield* threadSteps
          const runtimes = yield* makeProjectRuntimes({
            pid: 4242,
            build: 'test-build',
            token: 'scratch-token',
            maxProjects: 1,
            projectIdleMs: 60_000,
            graceMs: 1_000,
            draining: yield* SubscriptionRef.make(false),
            sessions: yield* makeSessionRegistry,
            home: dirs.home,
            scriptedModelFile: undefined,
            drain: Effect.void,
          })
          const refused = yield* Effect.flip(runtimes.acquire(dirs.project))
          assert.match(refused.message, /server was started with another version.*nothing was changed/u)
          assert.deepStrictEqual(yield* threadSteps, before)
        }).pipe(Effect.scoped),
      ),
    60_000,
  )
})
