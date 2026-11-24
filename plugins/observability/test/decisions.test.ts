import { NodeServices } from '@effect/platform-node'
import { SqliteClient } from '@effect/sql-sqlite-node'
import { assert, describe, it } from '@effect/vitest'
import { DecisionLog, makeKernel, Verdict } from '@maocode/kernel'
import { Effect, FileSystem, Layer, Path } from 'effect'
import { TestClock } from 'effect/testing'
import { DecisionRing, decisionRing, decisionsPlugin, decisionsRecent, sqlDecisionRing } from '../src/index.ts'

const deny = (index: number) => ({ operationId: 'op', contribution: `p/guard-${index}`, verdict: Verdict.deny(`no ${index}`), correlationId: `c${index}` })

describe('decisionRing', () => {
  it.effect('is the DecisionLog and keeps only the newest entries, oldest first', () =>
    Effect.gen(function* () {
      const log = yield* DecisionLog
      yield* TestClock.adjust('2 seconds')
      for (let index = 0; index < 5; index++) log.record(deny(index))
      const ring = yield* DecisionRing
      assert.deepStrictEqual(
        ring.recent().map(entry => [entry.sequence, entry.contribution]),
        [
          [2, 'p/guard-2'],
          [3, 'p/guard-3'],
          [4, 'p/guard-4'],
        ],
      )
      assert.deepStrictEqual(
        ring.recent(1).map(entry => [entry.sequence, entry.at]),
        [[4, 2_000]],
      )
    }).pipe(Effect.provide(decisionRing({ capacity: 3 }))),
  )

  it.effect('is empty before any verdict', () =>
    Effect.gen(function* () {
      const ring = yield* DecisionRing
      assert.deepStrictEqual(ring.recent(), [])
    }).pipe(Effect.provide(decisionRing())),
  )
})

describe('sqlDecisionRing', () => {
  it.live('persists verdicts, so a later process (a second layer on the same file) reads them through decisions.recent', () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem
      const path = yield* Path.Path
      const filename = path.join(yield* fs.makeTempDirectoryScoped({ prefix: 'maocode-decisions-' }), 'decisions.sqlite')
      const sqlite = () => SqliteClient.layer({ filename })
      // The first process records five verdicts and closes: closing writes what the background writer had not yet.
      yield* Effect.gen(function* () {
        const log = yield* DecisionLog
        for (let index = 0; index < 5; index++) log.record(deny(index))
      }).pipe(Effect.provide(sqlDecisionRing({ capacity: 3 }).pipe(Layer.provide(sqlite()))))
      // The second one never saw them in memory; decisions.recent answers from the table, newest `capacity` rows only.
      const entries = yield* Effect.gen(function* () {
        const kernel = yield* makeKernel([decisionsPlugin])
        return (yield* kernel.invoke(decisionsRecent, {})).entries
      }).pipe(Effect.provide(sqlDecisionRing({ capacity: 3 }).pipe(Layer.provide(sqlite()))))
      assert.deepStrictEqual(
        entries.map(entry => [entry.contribution, entry.verdict]),
        [
          ['p/guard-2', Verdict.deny('no 2')],
          ['p/guard-3', Verdict.deny('no 3')],
          ['p/guard-4', Verdict.deny('no 4')],
        ],
      )
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  )
})
