import { assert, describe, it } from '@effect/vitest'
import { inboxList } from '@notrecode/inbox/contracts'
import { type Invocation, withInvocation } from '@notrecode/kernel/invocation'
import { Kernel } from '@notrecode/kernel/kernel-service'
import { human } from '@notrecode/kernel-test/invocation'
import { type ModelRequest, modelsInvoke } from '@notrecode/models/contracts'
import { Effect, Stream } from 'effect'
import type { Budget } from '../src/contracts.ts'
import { session } from './harness.ts'

/** A web-token participant: the person chats through the SDK, not through this installation's own CLI. */
const me = human('me', { correlationId: 'me' })
/** The installation's own participant: every `notre` process (and so `notre inbox`) runs as this identity. */
const local = human('local', { correlationId: 'local' })

const ask = (prompt: string, maxOutputTokens: number): ModelRequest => ({
  model: 'scripted/default',
  messages: [{ role: 'user', content: prompt }],
  maxOutputTokens,
})

const notificationTitles = (participant: Invocation) =>
  Effect.gen(function* () {
    const kernel = yield* Kernel
    const page = yield* kernel.invoke(inboxList, { status: 'all' }).pipe(withInvocation(participant))

    return page.items
      .filter(item => item.notification?.producer === 'budgets')
      .map(item => item.title)
      .toReversed()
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

describe('budget alert recipients', () => {
  it.live(
    'an installation budget crossed by a token participant also alerts the installation owner, so `notre inbox` sees it',
    () =>
      session(
        {
          turns: [{ text: ['spent'], usage: { inputTokens: 700, outputTokens: 700 } }],
          budgets: { maxOutputTokens: 16, budgets: [installationBudget('install-cost')] },
        },
        Effect.gen(function* () {
          yield* spendThroughMe.pipe(withInvocation(me))
          assert.deepStrictEqual(yield* notificationTitles(me), ['Budget install-cost at 87%'], "the caller's inbox")
          assert.deepStrictEqual(yield* notificationTitles(local), ['Budget install-cost at 87%'], "the installation owner's inbox")
        }),
      ),
    15_000,
  )

  it.live(
    'when the caller is the installation owner, the alert is filed once',
    () =>
      session(
        {
          turns: [{ text: ['spent'], usage: { inputTokens: 700, outputTokens: 700 } }],
          budgets: { maxOutputTokens: 16, owner: 'me', budgets: [installationBudget('install-cost')] },
        },
        Effect.gen(function* () {
          yield* spendThroughMe.pipe(withInvocation(me))
          assert.deepStrictEqual(yield* notificationTitles(me), ['Budget install-cost at 87%'])
          assert.deepStrictEqual(yield* notificationTitles(local), [], 'the owner is the caller: one row, not two')
        }),
      ),
    15_000,
  )

  it.live(
    "alertRecipients: 'caller' keeps an installation budget's alert with the person behind the call",
    () =>
      session(
        {
          turns: [{ text: ['spent'], usage: { inputTokens: 700, outputTokens: 700 } }],
          budgets: { maxOutputTokens: 16, alertRecipients: 'caller', budgets: [installationBudget('install-cost')] },
        },
        Effect.gen(function* () {
          yield* spendThroughMe.pipe(withInvocation(me))
          assert.deepStrictEqual(yield* notificationTitles(me), ['Budget install-cost at 87%'])
          assert.deepStrictEqual(yield* notificationTitles(local), [])
        }),
      ),
    15_000,
  )

  it.live(
    'a per-participant budget alerts that participant only, never the installation owner',
    () =>
      session(
        {
          turns: [{ text: ['spent'], usage: { inputTokens: 700, outputTokens: 700 } }],
          budgets: {
            maxOutputTokens: 16,
            budgets: [{ id: 'me-cost', scope: 'participant', metric: 'costMicros', window: 'day', limit: 1_600, alertPercent: 80, pausePercent: 500 }],
          },
        },
        Effect.gen(function* () {
          yield* spendThroughMe.pipe(withInvocation(me))
          assert.deepStrictEqual(yield* notificationTitles(me), ['Budget me-cost at 87%'])
          assert.deepStrictEqual(yield* notificationTitles(local), [], 'a scoped budget stays with its person')
        }),
      ),
    15_000,
  )
})
