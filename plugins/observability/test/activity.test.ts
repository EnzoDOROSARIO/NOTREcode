import { assert, describe, it } from '@effect/vitest'
import { activityPlugin } from '@maocode/activity'
import { activityList } from '@maocode/activity/contracts'
import { DecisionLog, makeKernel, Verdict } from '@maocode/kernel'
import { Effect } from 'effect'
import { TestClock } from 'effect/testing'
import { decisionRing, makeDecisionsPlugin } from '../src/index.ts'

/**
 * The observability adapters: `decision` as an activity kind over `decisions.recent`. The row type does not carry the
 * participant that caused it, so the kind is withheld from a caller that reached this kernel through a server
 * (`CallerGrant` set): a restricted caller cannot prove an entry is its own, and the plan fails closed (rule 11).
 */

const deny = { operationId: 'runs.start', contribution: 'runs/guard', verdict: Verdict.deny('the run is not yours'), correlationId: 'c-deny' }
const ask = { operationId: 'plugins.install', contribution: 'plugins/guard', verdict: Verdict.ask('it loads code'), correlationId: 'c-ask' }
const approved = {
  operationId: 'plugins.install',
  contribution: 'plugins/guard',
  verdict: Verdict.allow,
  correlationId: 'c-allow',
  approvedBy: 'alice',
}

describe('observability activity kinds', () => {
  it.effect('lists guard decisions: deny is a warning, ask and an approved allow are info, with the command that digs in', () =>
    Effect.gen(function* () {
      const log = yield* DecisionLog
      yield* TestClock.adjust('1 second')
      log.record(deny)
      yield* TestClock.adjust('1 second')
      log.record(ask)
      yield* TestClock.adjust('1 second')
      log.record(approved)
      const kernel = yield* makeKernel([makeDecisionsPlugin(), activityPlugin({ kinds: ['decision'] })])
      const listed = yield* kernel.invoke(activityList, {})

      assert.deepStrictEqual(listed.kinds, [{ kind: 'decision', state: 'ok', count: 3, message: null }])
      assert.deepStrictEqual(
        listed.entries.map(entry => [entry.id, entry.at, entry.level, entry.title, entry.detail, entry.inspect]),
        [
          ['decision:2', 3_000, 'info', 'plugins.install approved by alice', null, 'mao decisions'],
          ['decision:1', 2_000, 'info', 'plugins.install ask', 'it loads code', 'mao decisions'],
          ['decision:0', 1_000, 'warn', 'runs.start deny', 'the run is not yours', 'mao decisions'],
        ],
      )
    }).pipe(Effect.scoped, Effect.provide(decisionRing({ capacity: 16 }))),
  )
})
