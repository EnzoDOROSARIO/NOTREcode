import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, it } from '@effect/vitest'
import { SqlitePlatform } from '@notrecode/storage/platform-sqlite'
import { Effect, FileSystem } from 'effect'
import { SqlClient } from 'effect/sql'
import { migrate, migrateHome } from '../src/migrate-home.ts'
import { bootEntry } from '@notrecode/host/compile-cache'

it.effect('migrates only after checking every column, preserves the original and does not repeat', () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const user = yield* fs.makeTempDirectoryScoped()
    const old = `${user}/.maocode`
    const next = `${user}/.notrecode`
    yield* fs.makeDirectory(`${old}/profiles`, { recursive: true })
    const profile = JSON.stringify({ name: 'alex', format: 'maocode.profile', version: 1, notes: [`${old}/untouched`] })
    yield* fs.writeFileString(`${old}/profiles/alex.json`, profile)
    yield* fs.writeFileString(`${old}/config.json`, JSON.stringify({ dataDir: `${old}/data` }))
    const db = SqlitePlatform.open({ filename: `${old}/maocode.sqlite` })
    yield* Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient
      yield* sql`CREATE TABLE projects(path TEXT, note TEXT)`
      yield* sql`INSERT INTO projects VALUES (${`${old}/work`},${`${old}/unknown`})`
    }).pipe(Effect.provide(db))
    const error = yield* Effect.flip(migrate({ user, bootEntry }))
    assert.include(String(error), 'projects.note')
    assert.isFalse(yield* fs.exists(next))
    yield* Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient
      yield* sql`UPDATE projects SET note='unchanged'`
    }).pipe(Effect.provide(db))
    yield* migrate({ user, bootEntry })
    yield* migrate({ user, bootEntry })
    assert.isFalse(yield* fs.exists(old))
    const backups = (yield* fs.readDirectory(user)).filter(name => name.startsWith('.maocode.backup-'))
    assert.lengthOf(backups, 1)
    const backup = `${user}/${backups[0]}`
    assert.strictEqual(yield* fs.readFileString(`${backup}/profiles/alex.json`), profile)
    assert.include(yield* fs.readFileString(`${next}/profiles/alex.json`), 'notrecode.profile')
    assert.include(yield* fs.readFileString(`${next}/profiles/alex.json`), `${old}/untouched`)
    assert.include(yield* fs.readFileString(`${next}/config.json`), `${next}/data`)
    for (const [filename, root] of [
      [`${backup}/maocode.sqlite`, old],
      [`${next}/notrecode.sqlite`, next],
    ] as const) {
      yield* Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient
        assert.deepStrictEqual(yield* sql`SELECT * FROM projects`, [{ path: `${root}/work`, note: 'unchanged' }])
      }).pipe(Effect.provide(SqlitePlatform.open({ filename, readonly: true })))
    }
  }).pipe(Effect.provide(NodeServices.layer)),
)

it.effect('rewrites the stores the provider CLIs keep in their profiles: Codex rollouts and OpenCode worktrees', () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const user = yield* fs.makeTempDirectoryScoped()
    const old = `${user}/.maocode`
    const next = `${user}/.notrecode`
    const codex = '/ai-accounts/profiles/codex/codex-alex2'
    const opencode = '/ai-accounts/profiles/opencode/opencode-go-alex/data/opencode'
    yield* fs.makeDirectory(old + codex, { recursive: true })
    yield* fs.makeDirectory(old + opencode, { recursive: true })
    yield* Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient
      yield* sql`CREATE TABLE threads(id TEXT, rollout_path TEXT)`
      yield* sql`INSERT INTO threads VALUES ('t1', ${`${old}${codex}/sessions/rollout-1.jsonl`})`
    }).pipe(Effect.provide(SqlitePlatform.open({ filename: `${old}${codex}/state_5.sqlite` })))
    yield* Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient
      yield* sql`CREATE TABLE project(id TEXT, worktree TEXT)`
      yield* sql`INSERT INTO project VALUES ('p1', ${`${old}/work`})`
    }).pipe(Effect.provide(SqlitePlatform.open({ filename: `${old}${opencode}/opencode.db` })))
    yield* migrate({ user, bootEntry })
    const read = (filename: string, query: string) =>
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient
        return yield* sql.unsafe<{ value: string }>(query)
      }).pipe(Effect.provide(SqlitePlatform.open({ filename, readonly: true })))
    assert.deepStrictEqual(yield* read(`${next}${codex}/state_5.sqlite`, 'SELECT rollout_path AS value FROM threads'), [
      { value: `${next}${codex}/sessions/rollout-1.jsonl` },
    ])
    assert.deepStrictEqual(yield* read(`${next}${opencode}/opencode.db`, 'SELECT worktree AS value FROM project'), [{ value: `${next}/work` }])
  }).pipe(Effect.provide(NodeServices.layer)),
)

it.effect('never migrates from a run without a terminal', () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const user = yield* fs.makeTempDirectoryScoped()
    yield* fs.makeDirectory(`${user}/.maocode`)
    assert.isFalse(yield* Effect.promise(() => migrateHome({ user, interactive: false, bootEntry })))
    assert.isTrue(yield* fs.exists(`${user}/.maocode`))
    assert.isFalse(yield* fs.exists(`${user}/.notrecode`))
    assert.isTrue(yield* Effect.promise(() => migrateHome({ user, interactive: true, bootEntry })))
    assert.isTrue(yield* fs.exists(`${user}/.notrecode`))
  }).pipe(Effect.provide(NodeServices.layer)),
)

it.effect('does not migrate a running server or overwrite an existing home', () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const user = yield* fs.makeTempDirectoryScoped()
    const file = `${user}/.maocode/servers/serve.lock`
    yield* fs.makeDirectory(`${user}/.maocode/servers`, { recursive: true })
    yield* fs.writeFileString(file, JSON.stringify({ pid: process.pid }))
    const refusal = yield* Effect.flip(migrate({ user, bootEntry }))
    assert.strictEqual(refusal._tag, 'MigrationFailed')
    assert.include(refusal.message, `pid ${process.pid}`)
    assert.include('hint' in refusal ? refusal.hint : '', `kill ${process.pid}`)
    yield* fs.makeDirectory(`${user}/.notrecode`)
    yield* migrate({ user, bootEntry })
    assert.isTrue(yield* fs.exists(file))
  }).pipe(Effect.provide(NodeServices.layer)),
)
