import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { migrate } from '@notrecode/storage'
import { SqlitePlatform } from '@notrecode/storage/platform-sqlite'
import { Context, Effect, FileSystem, Layer, Logger, Path, Ref, References } from 'effect'
import { TestClock } from 'effect/testing'
import { SqlClient } from 'effect/sql'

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
})
