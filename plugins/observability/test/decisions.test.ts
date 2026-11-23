import { assert, describe, it } from '@effect/vitest'
import { DecisionLog, Verdict } from '@maocode/kernel'
import { Effect } from 'effect'
import { TestClock } from 'effect/testing'
import { DecisionRing, decisionRing } from '../src/index.ts'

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
