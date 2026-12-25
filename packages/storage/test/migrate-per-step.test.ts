import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { type HeldStep, HeldSteps, type Migration, migrate, rewriteInBatches } from '@notrecode/storage'
import { SqlitePlatform } from '@notrecode/storage/platform-sqlite'
import { Context, Effect, Exit, FileSystem, Layer, Logger, Path, Ref, References } from 'effect'
import { TestClock } from 'effect/testing'
import { SqlClient } from 'effect/sql'
import type { SqlError } from 'effect/sql/SqlError'

const databaseFile = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path

  return path.join(yield* fs.makeTempDirectoryScoped(), 'steps.db')
})

describe('storage migrate', () => {
  // 2026-12-20: a successor serve applied two threads migrations in one transaction and held the write lock for their
  // sum (20 s) while the old serve still served; each migration commits on its own, so the lock is held for one at a time.
  it.effect('commits each migration before running the next one', () =>
    Effect.gen(function* () {
      const filename = yield* databaseFile
      const migrating = Context.get(yield* Layer.build(SqlitePlatform.node({ filename })), SqlClient.SqlClient)
      const watching = Context.get(yield* Layer.build(SqlitePlatform.node({ filename })), SqlClient.SqlClient)
      const seenByOthers = yield* Ref.make<ReadonlyArray<string>>([])
      yield* migrate({
        plugin: 'steps',
        migrations: [
          { id: '001-first', run: Effect.asVoid(migrating`CREATE TABLE first (id INTEGER PRIMARY KEY)`) },
          {
            id: '002-second',
            run: watching<{ readonly id: string }>`SELECT id FROM _migrations WHERE plugin = 'steps'`.pipe(
              Effect.flatMap(rows =>
                Ref.set(
                  seenByOthers,
                  rows.map(row => row.id),
                ),
              ),
            ),
          },
        ],
      }).pipe(Effect.provideService(SqlClient.SqlClient, migrating))
      assert.deepStrictEqual(yield* Ref.get(seenByOthers), ['001-first'])
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  )

  // 2026-12-22: `notre runs follow` on a loaded host printed "warning: storage migration held the write lock" 13 times on
  // stderr. A slow migration write is the server's measurement, not a CLI warning: it logs below WARN, the level a CLI
  // command prints from, and keeps the held time on the record.
  it.effect('a migration write that holds the lock past its budget logs below a warning, with the held time', () =>
    Effect.gen(function* () {
      const filename = yield* databaseFile
      const sql = Context.get(yield* Layer.build(SqlitePlatform.node({ filename })), SqlClient.SqlClient)
      const logged: Array<{ readonly level: string; readonly message: unknown; readonly heldMs: unknown }> = []
      const logger = Logger.make<unknown, void>(record =>
        logged.push({
          level: record.logLevel,
          message: Array.isArray(record.message) ? record.message[0] : record.message,
          heldMs: record.fiber.getRef(References.CurrentLogAnnotations)['heldMs'],
        }),
      )
      yield* migrate({
        plugin: 'slow',
        // The controlled clock moves while the migration's transaction holds the write lock.
        migrations: [{ id: '001-slow', run: TestClock.adjust('500 millis') }],
      }).pipe(
        Effect.provideService(SqlClient.SqlClient, sql),
        Effect.provideService(References.MinimumLogLevel, 'All'),
        Effect.provide(Logger.layer([logger], { mergeWithExisting: false })),
      )
      const held = logged.filter(entry => entry.message === 'storage migration held the write lock')
      assert.deepStrictEqual(held, [{ level: 'Info', message: 'storage migration held the write lock', heldMs: 500 }])
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  )

  // 2026-12-25: a newer `notre threads list` beside an older live server ran 7 steps on its database; one that renamed a
  // column made that server's own list fail.
  it.effect('a process beside a running server leaves a new step of a used plugin alone, and still lets a new plugin start', () =>
    Effect.gen(function* () {
      const filename = yield* databaseFile
      const sql = Context.get(yield* Layer.build(SqlitePlatform.node({ filename })), SqlClient.SqlClient)
      const first = { id: '001-notes', run: Effect.asVoid(sql`CREATE TABLE notes (body TEXT)`) }
      const rename = { id: '002-rename', run: Effect.asVoid(sql`ALTER TABLE notes RENAME COLUMN body TO content`) }
      const other = { id: '001-other', run: Effect.asVoid(sql`CREATE TABLE other (id INTEGER)`) }
      const columns = Effect.map(sql<{ readonly name: string }>`SELECT name FROM pragma_table_info('notes')`, rows => rows.map(row => row.name))
      const held: Array<HeldStep> = []
      yield* Effect.gen(function* () {
        yield* migrate({ plugin: 'notes', migrations: [first] })
        const beside = Effect.provideService(HeldSteps, held)
        assert.deepStrictEqual(yield* migrate({ plugin: 'notes', migrations: [first] }).pipe(beside), [])
        assert.deepStrictEqual(held, [])
        assert.isTrue(Exit.isFailure(yield* Effect.exit(migrate({ plugin: 'notes', migrations: [first, rename] }).pipe(beside))))
        assert.deepStrictEqual(held, [{ plugin: 'notes', id: '002-rename' }])
        assert.deepStrictEqual(yield* columns, ['body'])
        assert.deepStrictEqual(yield* migrate({ plugin: 'other', migrations: [other] }).pipe(beside), ['001-other'])
        // The server itself, or its successor, sets no list and runs the step.
        assert.deepStrictEqual(yield* migrate({ plugin: 'notes', migrations: [first, rename] }), ['002-rename'])
        assert.deepStrictEqual(yield* columns, ['content'])
      }).pipe(Effect.provideService(SqlClient.SqlClient, sql))
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  )

  it.effect('beside a running server a new plugin runs its first steps only when they touch nothing but its own new tables', () =>
    Effect.gen(function* () {
      const sql = Context.get(yield* Layer.build(SqlitePlatform.node({ filename: yield* databaseFile })), SqlClient.SqlClient)
      const step = (id: string, run: Effect.Effect<unknown, SqlError>): Migration => ({ id, run: Effect.asVoid(run) })
      const own = step('001-own', sql`CREATE TABLE own (body TEXT)`)
      const touching: ReadonlyArray<Migration> = [
        step('002-changes', sql`ALTER TABLE notes ADD COLUMN stars INTEGER`),
        step('002-fills', sql`INSERT INTO own (body) SELECT body FROM "Notes"`),
        step('002-reads', sql`CREATE VIRTUAL TABLE own_search USING fts5(body, content='notes')`),
        step('002-indexes', sql`CREATE INDEX own_index ON notes (body)`),
        step('002-drops', sql`DROP INDEX notes_body`),
        step('002-copies', sql`CREATE TABLE own_copy AS SELECT body FROM notes`),
        step('002-refers', sql`CREATE TABLE own_more (note TEXT REFERENCES notes (body))`),
        step('002-same-name', sql`CREATE TABLE IF NOT EXISTS notes (body TEXT)`),
        step('002-writes', sql`UPDATE ${sql('notes')} SET body = ${'changed'}`),
        rewriteInBatches({ id: '002-rewrites', table: 'notes', rewrite: () => Effect.asVoid(sql`UPDATE notes SET body = 'changed'`) }),
      ]
      const everything = Effect.all([
        sql`SELECT name, sql FROM sqlite_master WHERE name <> '_migration_cursors' ORDER BY name`,
        sql`SELECT * FROM notes`,
        sql`SELECT plugin, id FROM _migrations`,
      ])
      yield* Effect.gen(function* () {
        yield* migrate({
          plugin: 'notes',
          migrations: [
            step('001-notes', sql`CREATE TABLE notes (body TEXT)`),
            step('002-index', sql`CREATE INDEX notes_body ON notes (body)`),
            step('003-first', sql`INSERT INTO notes (body) VALUES ('kept')`),
          ],
        })
        const before = yield* everything
        for (const second of touching) {
          const held: Array<HeldStep> = []
          const ran = yield* Effect.exit(migrate({ plugin: 'fresh', migrations: [own, second] }).pipe(Effect.provideService(HeldSteps, held)))
          assert.isTrue(Exit.isFailure(ran), second.id)
          assert.deepStrictEqual(held, [
            { plugin: 'fresh', id: '001-own' },
            { plugin: 'fresh', id: second.id },
          ])
          // The first step, harmless on its own, is taken back too: the plugin is there whole or not at all.
          assert.deepStrictEqual(yield* everything, before, second.id)
        }

        const held: Array<HeldStep> = []
        const migrations = [
          own,
          // A longer name that only contains an existing one is another table.
          step('002-more', sql`CREATE TABLE own_notes (body TEXT)`),
          step('003-fills', sql`INSERT INTO own_notes (body) VALUES ('mine')`),
          // A column of a new table named like an existing table reads nothing of it.
          step('003-column', sql`CREATE TABLE own_counts (day TEXT, notes INTEGER NOT NULL)`),
          rewriteInBatches({ id: '004-rewrites', table: 'own_notes', rewrite: () => Effect.asVoid(sql`UPDATE own_notes SET body = 'new'`) }),
        ]
        const ran = yield* migrate({ plugin: 'fresh', migrations }).pipe(Effect.provideService(HeldSteps, held), TestClock.withLive)
        assert.deepStrictEqual(
          ran,
          migrations.map(each => each.id),
        )
        assert.deepStrictEqual(held, [])
        assert.deepStrictEqual(yield* sql`SELECT body FROM own_notes`, [{ body: 'new' }])
      }).pipe(Effect.provideService(SqlClient.SqlClient, sql))
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  )
})
