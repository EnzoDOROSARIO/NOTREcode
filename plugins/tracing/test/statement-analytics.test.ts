import { assert, describe, it } from '@effect/vitest'
import { contribute } from '@notrecode/kernel/contribution'
import { makeKernel } from '@notrecode/kernel/kernel'
import { defineOperation } from '@notrecode/kernel/operation'
import { definePlugin } from '@notrecode/kernel/plugin'
import { SqlitePlatform } from '@notrecode/storage/platform-sqlite'
import { StatementCounts } from '@notrecode/storage/statement-counts'
import { Effect, Schema } from 'effect'
import { SqlClient } from 'effect/sql'
import { analyticsStatements } from '../src/statement-analytics.ts'
import { makeTracingPlugin } from '../src/tracing-plugin.ts'

const notesFind = defineOperation({
  id: 'notes.find',
  kind: 'query',
  description: 'Notes by id and by label.',
  input: Schema.Struct({ ids: Schema.Array(Schema.Int), label: Schema.String }),
  output: Schema.Int,
})

const notesPlugin = definePlugin({
  id: 'notes',
  version: '1.0.0',
  operations: [notesFind],
  setup: Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient
    yield* Effect.orDie(sql`CREATE TABLE notes (id INTEGER PRIMARY KEY, label TEXT)`)
    yield* Effect.orDie(
      sql`INSERT INTO notes ${sql.insert([
        { id: 1, label: 'kept' },
        { id: 2, label: 'kept' },
        { id: 3, label: 'kept' },
      ])}`,
    )

    return [
      contribute(notesFind).impl({
        name: 'sql',
        run: input =>
          Effect.gen(function* () {
            const byId = yield* sql`SELECT id FROM notes WHERE ${sql.in('id', input.ids)}`
            const byLabel = yield* sql`SELECT id FROM notes WHERE label = ${input.label}`

            return byId.length + byLabel.length
          }).pipe(Effect.orDie),
      }),
    ]
  }),
})

const database = () => SqlitePlatform.node({ filename: ':memory:' })

describe('analytics.statements', () => {
  it.effect('counts a statement once whatever its list length, with its rows, its caller, its plan and no bound value', () =>
    Effect.scoped(
      Effect.gen(function* () {
        const kernel = yield* makeKernel([makeTracingPlugin({ store: {} }), notesPlugin])
        yield* kernel.invoke(notesFind, { ids: [1, 2], label: 'a private label' })
        yield* kernel.invoke(notesFind, { ids: [1, 2, 3], label: 'kept' })
        const answer = yield* kernel.invoke(analyticsStatements, { operation: 'notes.find', sort: 'rows' })

        assert.deepStrictEqual(
          answer.statements.map(row => [row.calls, row.rows, row.topCallers.map(caller => [caller.caller, caller.calls]), row.scans]),
          [
            [2, 5, [['notes.find', 2]], []],
            [2, 3, [['notes.find', 2]], ['notes']],
          ],
          'the read by id uses the key, the read by label walks the table',
        )
        assert.match(answer.statements[0]?.plan[0] ?? '', /^SEARCH notes USING INTEGER PRIMARY KEY/)
        assert.notInclude(JSON.stringify(answer), 'a private label')
        assert.isNumber(answer.countedSince)

        const again = yield* kernel.invoke(analyticsStatements, { contains: 'EXPLAIN' })
        assert.deepStrictEqual(again.statements, [], 'the plans it asked for are not counted')
      }),
    ).pipe(Effect.provide(database())),
  )

  it.effect('names a full-text table as read whole only when no word narrows it', () =>
    Effect.scoped(
      Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient
        const kernel = yield* makeKernel([makeTracingPlugin({ store: {} })])
        yield* sql`CREATE VIRTUAL TABLE words USING fts5 (body)`
        yield* sql`SELECT rowid AS found FROM words WHERE words MATCH ${'a'}`
        yield* sql`SELECT rowid AS every FROM words`
        yield* sql`SELECT value AS each FROM json_each(${'[1]'})`
        const scansOf = (contains: string) => Effect.map(kernel.invoke(analyticsStatements, { contains }), answer => answer.statements.map(row => row.scans))

        assert.deepStrictEqual(yield* scansOf('AS found'), [[]])
        assert.deepStrictEqual(yield* scansOf('AS every'), [['words']])
        assert.deepStrictEqual(yield* scansOf('AS each'), [[]], 'a list of values is no table')
      }),
    ).pipe(Effect.provide(database())),
  )

  it.effect('counts nothing before someone asks, keeps the counts across an overlap, and stops with the last user', () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient
      const calls = () => StatementCounts.read(sql)?.statements.find(row => row.statement === 'SELECT 1')?.calls
      yield* sql`SELECT 1`
      assert.isUndefined(StatementCounts.read(sql))
      yield* Effect.scoped(
        Effect.gen(function* () {
          yield* Effect.scoped(Effect.andThen(StatementCounts.start(sql), sql`SELECT 1`))
          assert.isUndefined(StatementCounts.read(sql), 'the first user left before the second came')
          yield* StatementCounts.start(sql)
          yield* sql`SELECT 1`
          yield* Effect.scoped(Effect.andThen(StatementCounts.start(sql), sql`SELECT 1`))
          assert.strictEqual(calls(), 2, 'a user that leaves does not end the count of the other')
        }),
      )
      assert.isUndefined(StatementCounts.read(sql))
    }).pipe(Effect.provide(database())),
  )
})
