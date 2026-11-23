import { assert, describe, it } from '@effect/vitest'
import { makeKernel, withInvocation } from '@maocode/kernel'
import { Effect, Layer } from 'effect'
import { TestClock } from 'effect/testing'
import {
  budgetsPlugin,
  type DecisionRing,
  decisionRing,
  decisionsPlugin,
  decisionsRecent,
  memoryUsageStore,
  tracingPlugin,
  type UsageStore,
  usagePlugin,
} from '../src/index.ts'
import { asBuilder, chatInvoke, chatPlugin } from './fixtures.ts'

const services = Layer.mergeAll(memoryUsageStore, decisionRing({ capacity: 8 }))

const ask = (prompt: string) => ({ prompt, costMicros: 60 })

describe('budgetsPlugin', () => {
  it.effect('denies a participant whose spend reached its budget; the verdict lands in decisions.recent', () =>
    Effect.gen(function* () {
      const kernel = yield* makeKernel<UsageStore | DecisionRing>([
        usagePlugin,
        decisionsPlugin,
        chatPlugin,
        budgetsPlugin({ operations: ['chat.invoke'], budgets: [{ subject: 'participant', limitMicros: 100 }] }),
      ])
      yield* kernel.invoke(chatInvoke, ask('one')).pipe(asBuilder)
      yield* kernel.invoke(chatInvoke, ask('two')).pipe(asBuilder)
      const refused = yield* Effect.flip(kernel.invoke(chatInvoke, ask('three')).pipe(asBuilder))
      assert.strictEqual(refused._tag, 'OperationDenied')
      assert.include(refused._tag === 'OperationDenied' ? refused.reason : '', 'participant agent:builder spent 120µ$ of its 100µ$ budget')

      // Another participant has its own budget.
      yield* kernel.invoke(chatInvoke, ask('other'))

      const recent = yield* kernel.invoke(decisionsRecent, {})
      assert.deepStrictEqual(
        recent.entries.map(entry => [entry.operationId, entry.contribution, entry.verdict._tag, entry.correlationId]),
        [['chat.invoke', 'budgets/spend', 'Deny', 'turn-42']],
      )
    }).pipe(Effect.provide(services)),
  )

  it.effect('a windowed thread budget allows again once the window rolls', () =>
    Effect.gen(function* () {
      const kernel = yield* makeKernel<UsageStore | DecisionRing>([
        usagePlugin,
        chatPlugin,
        budgetsPlugin({ operations: ['chat.invoke'], budgets: [{ subject: 'thread', id: 'th-1', limitMicros: 50, windowMillis: 60_000 }] }),
      ])
      yield* kernel.invoke(chatInvoke, ask('one')).pipe(asBuilder)
      const refused = yield* Effect.flip(kernel.invoke(chatInvoke, ask('two')).pipe(asBuilder))
      assert.strictEqual(refused._tag, 'OperationDenied')
      // Other threads are outside this budget.
      yield* kernel
        .invoke(chatInvoke, ask('elsewhere'))
        .pipe(withInvocation({ participant: { id: 'agent:builder', kind: 'agent' }, scope: { thread: 'th-2' }, correlationId: 'c' }))
      yield* TestClock.adjust('61 seconds')
      assert.strictEqual(yield* kernel.invoke(chatInvoke, ask('three')).pipe(asBuilder), 'answer to: three')
    }).pipe(Effect.provide(services)),
  )

  it.effect('fails closed when spend cannot be read', () =>
    Effect.gen(function* () {
      const kernel = yield* makeKernel([chatPlugin, budgetsPlugin({ operations: ['chat.invoke'], budgets: [{ subject: 'participant', limitMicros: 100 }] })])
      const refused = yield* Effect.flip(kernel.invoke(chatInvoke, ask('one')))
      assert.strictEqual(refused._tag, 'OperationDenied')
      assert.include(refused._tag === 'OperationDenied' ? refused.reason : '', 'load usagePlugin')
    }).pipe(Effect.provide(services)),
  )

  it.effect('explain shows the guard before the trace span and the implementation; unconfigured operations stay direct', () =>
    Effect.gen(function* () {
      const kernel = yield* makeKernel<UsageStore | DecisionRing>([
        tracingPlugin,
        usagePlugin,
        chatPlugin,
        budgetsPlugin({ operations: ['chat.invoke', 'usage.record'], budgets: [{ subject: 'participant', limitMicros: 1 }] }),
      ])
      const plan = yield* kernel.explain(chatInvoke)
      assert.deepStrictEqual(
        plan.steps.map(step => `${step.phase}:${step.contribution}`),
        ['admit:budgets/spend', 'around:tracing/span', 'impl:chat/scripted'],
      )
      const plain = yield* makeKernel([usagePlugin, budgetsPlugin({ operations: ['chat.invoke', 'usage.record'], budgets: [] })])
      const usagePlan = yield* plain.explain(yield* plain.operation('usage.record'))
      assert.isTrue(usagePlan.direct)
    }).pipe(Effect.provide(services)),
  )
})
