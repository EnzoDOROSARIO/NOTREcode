import * as NodeFileSystem from '@effect/platform-node/NodeFileSystem'
import * as NodePath from '@effect/platform-node/NodePath'
import { assert, describe, it } from '@effect/vitest'
import { SqlitePlatform } from '@notrecode/storage/platform-sqlite'
import { Effect, FileSystem, Layer, Path } from 'effect'
import { SqlClient } from 'effect/sql'
import { TestClock } from 'effect/testing'
import { DatabaseSizeLog } from '../src/database-sizes.ts'

/** A home with a database, and `measure`, which does what the backup's child does: copy the file, then read the copy. */
const installation = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const home = yield* fs.makeTempDirectoryScoped({ prefix: 'notrecode-database-sizes-' })
  yield* fs.makeDirectory(path.join(home, 'backups'))
  const live = yield* Layer.build(SqlitePlatform.node({ filename: path.join(home, 'live.sqlite') }))
  let copies = 0
  const measure = Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient
    const snapshot = path.join(home, `copy-${(copies += 1)}.sqlite`)
    yield* sql`VACUUM INTO ${snapshot}`
    yield* DatabaseSizeLog.record({ home, snapshot })
  }).pipe(Effect.provideContext(live))

  return { home, live, measure, log: path.join(home, 'backups', 'database-sizes.jsonl') }
})

const layer = Layer.mergeAll(NodeFileSystem.layer, NodePath.layer)

describe('the sizes of the tables', () => {
  it.effect('names every table with its rows, its indexes, the free space and, from the second day, its growth', () =>
    Effect.gen(function* () {
      const { home, live, measure } = yield* installation
      assert.deepInclude(yield* DatabaseSizeLog.report(home), { measuredAt: null, tables: [] })

      yield* Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient
        yield* sql`CREATE TABLE notes (id INTEGER PRIMARY KEY, text TEXT NOT NULL)`
        yield* sql`CREATE INDEX notes_by_text ON notes (text)`
        yield* sql`CREATE TABLE labels (name TEXT PRIMARY KEY, text TEXT NOT NULL) WITHOUT ROWID`
        const fill = (from: number, to: number) =>
          sql`WITH RECURSIVE n(i) AS (SELECT ${from} UNION ALL SELECT i + 1 FROM n WHERE i < ${to})
            INSERT INTO notes (id, text) SELECT i, printf('%0200d', i) FROM n`
        yield* fill(1, 4000)
        yield* sql`INSERT INTO labels SELECT 'label ' || id, text FROM notes WHERE id <= 1000`
        yield* measure
        const first = yield* DatabaseSizeLog.report(home)
        assert.deepStrictEqual(
          first.tables
            .slice(0, 2)
            .map(table => ({ name: table.name, rows: table.rows, perDay: table.bytesPerDay, indexes: table.indexes.map(each => each.name) })),
          [
            { name: 'notes', rows: 4000, perDay: null, indexes: ['notes_by_text'] },
            { name: 'labels', rows: 1000, perDay: null, indexes: [] },
          ],
        )
        const notes = first.tables[0]
        assert.isAbove(notes?.bytes ?? 0, 4000 * 200)
        assert.strictEqual(notes?.indexBytes, notes?.indexes[0]?.bytes)
        assert.strictEqual(first.freeBytes, 0)
        assert.isNull(first.since)

        yield* TestClock.adjust('2 days')
        yield* fill(4001, 8000)
        yield* sql`DROP TABLE labels`
        yield* measure
        const second = yield* DatabaseSizeLog.report(home)
        const grown = second.tables.find(table => table.name === 'notes')
        const total = (table: typeof notes) => (table?.bytes ?? 0) + (table?.indexBytes ?? 0)
        assert.strictEqual(grown?.rows, 8000)
        assert.strictEqual(grown?.bytesPerDay, (total(grown) - total(notes)) / 2)
        assert.strictEqual(second.since, first.measuredAt)
        assert.isAbove(second.freeBytes ?? 0, 0, 'the dropped table left free pages in the live file')
        assert.isUndefined(second.next)
      }).pipe(Effect.provideContext(live))
    }).pipe(Effect.scoped, Effect.provide(layer)),
  )

  it.effect('a line that cannot be read is left out, and the others still answer', () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const { home, measure, log } = yield* installation
      yield* measure
      yield* fs.writeFileString(log, `{"at": 1, "cut\n${yield* fs.readFileString(log)}`)
      yield* TestClock.adjust('1 day')
      yield* measure
      assert.strictEqual((yield* fs.readFileString(log)).trimEnd().split('\n').length, 2)
      assert.isNotNull((yield* DatabaseSizeLog.report(home)).since)
    }).pipe(Effect.scoped, Effect.provide(layer)),
  )
})
