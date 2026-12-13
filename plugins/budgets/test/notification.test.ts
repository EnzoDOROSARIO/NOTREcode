import { assert, describe, it } from '@effect/vitest'
import { withInvocation } from '@notrecode/kernel/invocation'
import { Kernel } from '@notrecode/kernel/kernel-service'
import { human } from '@notrecode/kernel-test/invocation'
import { type ModelRequest, modelsInvoke } from '@notrecode/models/contracts'
import { notifyPublish } from '@notrecode/runtime-contracts/notifications'
import { Effect, Ref, Stream } from 'effect'
import type { Budget } from '../src/contracts.ts'
import { budgetAlertKey, budgetsExceededKind, budgetsThresholdKind } from '../src/notification.ts'
import { session } from './harness.ts'

/** A token participant: the person chats through the SDK, not through this installation's own CLI. */
const me = human('me', { correlationId: 'me' })

const ask = (prompt: string, maxOutputTokens: number): ModelRequest => ({
  model: 'scripted/default',
  messages: [{ role: 'user', content: prompt }],
  maxOutputTokens,
})

const installationBudget = (id: string): Budget => ({
  id,
  scope: 'installation',
  metric: 'costMicros',
  window: 'day',
  limit: 1_600,
  alertPercent: 80,
  pausePercent: 500,
})

/** One model call of 1400 micro-dollars: 87 % of a 1600 budget, past its 80 % alert and below its pause. */
const spendThroughMe = Effect.gen(function* () {
  const kernel = yield* Kernel
  const text = yield* kernel.stream(modelsInvoke, ask('spend', 16)).pipe(
    Stream.flatMap(part => (part._tag === 'TextDelta' ? Stream.make(part.delta) : Stream.empty)),
    Stream.mkString,
  )
  assert.strictEqual(text, 'spent')
})

describe('budget alerts are neutral notifications', () => {
  it('the two kinds are declared by the budgets producer, one ready and one failed', () => {
    assert.strictEqual(budgetsThresholdKind.producer, 'budgets')
    assert.strictEqual(budgetsThresholdKind.severity, 'ready')
    assert.strictEqual(budgetsExceededKind.severity, 'failed')
    // One row per budget, subject, window and level: the same crossing of the same window dedupes.
    const key = budgetAlertKey({ budgetId: 'b1', subject: 'installation', window: 1_000, level: 'alert' })
    assert.strictEqual(key, 'budget:b1:installation:1000:alert')
    assert.strictEqual(key, budgetAlertKey({ budgetId: 'b1', subject: 'installation', window: 1_000, level: 'alert' }))
    assert.notStrictEqual(key, budgetAlertKey({ budgetId: 'b1', subject: 'installation', window: 2_000, level: 'alert' }))
  })

  it.live(
    'a crossing is published to the neutral receiver as it happens, with no inbox loaded: one event per recipient, deduped by window',
    () =>
      Effect.gen(function* () {
        const seen = yield* Ref.make<ReadonlyArray<string>>([])
        yield* session(
          {
            turns: [
              { text: ['spent'], usage: { inputTokens: 700, outputTokens: 700 } },
              // A second call in the same window: the alert must not be published twice.
              { text: ['spent'], usage: { inputTokens: 700, outputTokens: 700 } },
            ],
            budgets: { maxOutputTokens: 16, budgets: [installationBudget('install-cost')] },
            capture: seen,
          },
          Effect.gen(function* () {
            const kernel = yield* Kernel
            // Nothing stores an event here: the capture receiver is the only `notify.publish`, and the inbox is absent.
            assert.isTrue((yield* Effect.option(kernel.operation('inbox.list')))._tag === 'None', 'the center is not loaded')
            yield* spendThroughMe.pipe(withInvocation(me))
            const events = yield* Ref.get(seen)
            assert.deepStrictEqual(events, ['budgets/budgets.threshold:Participant:me', 'budgets/budgets.threshold:Participant:local'])
            // A second call in the same window is the same crossing: `store.claimAlert` keeps it to one row.
            yield* spendThroughMe.pipe(withInvocation(me))
            assert.deepStrictEqual(yield* Ref.get(seen), events, 'the same alert in the same window is published once')
            assert.strictEqual(notifyPublish.id, 'notify.publish')
          }),
        )
      }),
    15_000,
  )
})
