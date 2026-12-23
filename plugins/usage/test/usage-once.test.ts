import * as NodeServices from '@effect/platform-node/NodeServices'
import { SqliteClient } from '@effect/sql-sqlite-node'
import { assert, describe, it } from '@effect/vitest'
import { makeKernel } from '@notrecode/kernel/kernel'
import { type UsageRecordInput, usageRecord, usageReport } from '@notrecode/runtime-contracts/usage'
import { Effect, FileSystem, Layer, Path } from 'effect'
import { usagePlugin } from '../src/usage-plugin.ts'
import { memoryUsageStore } from '../src/usage-store.ts'
import { sqlUsageStore } from '../src/usage-store-sql.ts'

/** Two readers of one CLI session each see the same report; the name of the report, not the reader, is what is counted. */
const spend: UsageRecordInput = {
  provider: 'scripted',
  model: 'm/a',
  thread: 't1',
  inputTokens: 10,
  outputTokens: 4,
  cachedTokens: 0,
  costMicros: 3,
  measured: true,
}

const totals = { groupBy: 'thread' } as const

describe('one spend recorded twice', () => {
  it.effect('is counted once by its name and said to be a repeat; a spend without a name always counts', () =>
    Effect.gen(function* () {
      const sql = sqlUsageStore.pipe(Layer.provide(SqliteClient.layer({ filename: ':memory:' })))
      for (const store of [memoryUsageStore, sql])
        yield* Effect.gen(function* () {
          const kernel = yield* makeKernel([usagePlugin])
          const answers = yield* Effect.forEach(['line-1', 'line-1', 'line-2'], once => kernel.invoke(usageRecord, { ...spend, once }))
          assert.deepStrictEqual(
            answers.map(entry => entry.repeated),
            [undefined, true, undefined],
          )
          yield* kernel.invoke(usageRecord, spend)
          yield* kernel.invoke(usageRecord, spend)
          const report = yield* kernel.invoke(usageReport, totals)
          assert.deepStrictEqual(
            report.groups.map(group => [group.key, group.calls, group.outputTokens]),
            [['t1', 4, 16]],
          )
        }).pipe(Effect.provide(store))
    }),
  )

  it.live('is counted once by two servers on one database file', () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const path = yield* Path.Path
      const filename = path.join(yield* fs.makeTempDirectoryScoped({ prefix: 'notrecode-usage-once-' }), 'usage.db')
      const server = Effect.gen(function* () {
        const store = yield* Layer.build(sqlUsageStore.pipe(Layer.provide(SqliteClient.layer({ filename }))))

        return yield* makeKernel([usagePlugin]).pipe(Effect.provideContext(store))
      })
      const servers = [yield* server, yield* server]
      yield* Effect.forEach(servers, kernel => kernel.invoke(usageRecord, { ...spend, once: 'line-1' }), { concurrency: 'unbounded' })
      for (const kernel of servers)
        assert.deepStrictEqual(
          (yield* kernel.invoke(usageReport, totals)).groups.map(group => group.calls),
          [1],
        )
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  )
})
