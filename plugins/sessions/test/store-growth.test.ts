import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { migrate } from '@notrecode/storage'
import { SqlitePlatform } from '@notrecode/storage/platform-sqlite'
import { statementPlans } from '@notrecode/storage/testing'
import { Effect, FileSystem, Path } from 'effect'
import { SqlClient } from 'effect/sql'
import { type IndexedSession, makeStore, migrations } from '../src/store.ts'

const session = (key: string, ...said: ReadonlyArray<string>): IndexedSession => ({
  key,
  source: 'claude',
  path: `/sessions/${key}.jsonl`,
  fingerprint: `${said.length}`,
  title: key,
  cwd: null,
  startedAt: 1,
  updatedAt: said.length,
  messages: said.map(text => ({ role: 'user', text })),
})

/** A migrated store with full-text search on a fresh file. */
const withStore = <A, E>(use: (store: ReturnType<typeof makeStore>, sql: SqlClient.SqlClient) => Effect.Effect<A, E>) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const root = yield* fs.makeTempDirectoryScoped({ prefix: 'sessions-growth-' })
    return yield* Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient
      yield* migrate({ plugin: 'sessions', migrations })
      const store = makeStore(sql)
      assert.isTrue(yield* store.prepareFts, 'this build has FTS5')
      return yield* use(store, sql)
    }).pipe(Effect.provide(SqlitePlatform.node({ filename: path.join(root, 'notre.db') })))
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer))

const matches = (store: ReturnType<typeof makeStore>, word: string) =>
  Effect.map(store.match({ words: [word], source: undefined, fts: true }), rows => rows.map(row => [row.key, row.seq]))

const aboutText = (statement: string) => statement.includes('sessions_fts')

/** A session that grew by one message was dropped and written again whole, and each drop read the text of every session (2026-12-23). */
describe('indexing a session again', () => {
  it.effect('writes only the messages it gained', () =>
    withStore((store, sql) =>
      Effect.gen(function* () {
        yield* store.write(session('a', 'apple', 'banana'), true, 1)
        const plans = yield* statementPlans(sql, store.write(session('a', 'apple', 'banana', 'cherry'), true, 2), aboutText)
        assert.deepStrictEqual(
          plans.map(plan => plan.statement.split(' ')[0]),
          ['INSERT'],
          'one new message, one write, and nothing read or dropped',
        )
        assert.deepStrictEqual(yield* matches(store, 'apple'), [['a', 0]])
        assert.deepStrictEqual(yield* matches(store, 'cherry'), [['a', 2]])
        assert.deepInclude(yield* store.summary('a'), { messages: 3, updatedAt: 3 })
      }),
    ),
  )

  it.effect('starts over when an earlier message changed or the session got shorter', () =>
    withStore(store =>
      Effect.gen(function* () {
        yield* store.write(session('a', 'apple', 'banana'), true, 1)
        yield* store.write(session('a', 'apricot', 'banana', 'cherry'), true, 2)
        assert.deepStrictEqual(yield* matches(store, 'apple'), [])
        assert.deepStrictEqual(yield* matches(store, 'banana'), [['a', 1]])
        yield* store.write(session('a', 'apricot'), true, 3)
        assert.deepStrictEqual(yield* matches(store, 'banana'), [])
        assert.deepStrictEqual(yield* matches(store, 'apricot'), [['a', 0]])
      }),
    ),
  )

  it.effect('drops many sessions with one read of the text, and keeps the others', () =>
    withStore((store, sql) =>
      Effect.gen(function* () {
        yield* Effect.forEach(['a', 'b', 'c'], key => store.write(session(key, 'apple'), true, 1), { discard: true })
        const plans = yield* statementPlans(sql, store.remove(['a', 'b'], true), aboutText)
        assert.lengthOf(plans, 1)
        assert.deepStrictEqual(yield* matches(store, 'apple'), [['c', 0]])
      }),
    ),
  )
})
