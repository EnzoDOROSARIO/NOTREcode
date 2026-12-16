// @vitest-environment happy-dom
import { assert, describe, it } from '@effect/vitest'
import type { StatusItem } from '@notrecode/runtime-contracts/status-items'
import type { TransportClient } from '@notrecode/transport/client'
import { KernelClient } from '@notrecode/web-plugin/client'
import { FocusedThread } from '@notrecode/web-plugin/focused-thread'
import { StatusItemAnswers } from '@notrecode/web-plugin/status-item'
import { Effect, Schema, Stream } from 'effect'
import { SceneKernel } from '../../../tooling/ui-scenes/kernel.ts'

/**
 * A status item's declared query input is a template (`{threadId}`): the web bar must fill it from the focused thread
 * instead of sending the literal placeholder, and must use `withoutThread` (or send nothing) while no thread is focused.
 */

const goals: StatusItem = {
  _tag: 'StatusItem',
  plugin: 'goals',
  id: 'goal',
  title: 'Goal',
  query: { operation: 'goals.get', input: { threadId: '{threadId}' } },
  label: ['goal {goal.rounds}/{goal.maxRounds} {goal.phase}'],
}

const budgets: StatusItem = {
  _tag: 'StatusItem',
  plugin: 'budgets',
  id: 'thread',
  title: 'Budget',
  query: { operation: 'budgets.status', input: { thread: '{threadId}' }, withoutThread: {} },
  label: ['budget {0.percent}%'],
}

const recordingClient = (kernel: SceneKernel, calls: Array<{ readonly operation: string; readonly input: Schema.Json }>): TransportClient => ({
  ...kernel.client,
  invokeById: (operation, input, options) => {
    calls.push({ operation, input })
    return kernel.client.invokeById(operation, input, options)
  },
})

const makeKernel = () =>
  SceneKernel.make({
    scene: 'status-item-query',
    fixtures: [
      { operation: 'goals.get', reply: { ok: true, output: { goal: null, events: [] } } },
      { operation: 'budgets.status', reply: { ok: true, output: [] } },
    ],
  })

describe('a status item query follows the focused thread', () => {
  it.effect('fills {threadId} from the focused thread instead of sending the literal placeholder', () =>
    Effect.gen(function* () {
      document.documentElement.setAttribute('data-focused-thread', 'thread-42')
      const kernel = yield* makeKernel()
      const calls: Array<{ readonly operation: string; readonly input: Schema.Json }> = []
      yield* StatusItemAnswers.of(goals).pipe(
        Stream.take(1),
        Stream.runCollect,
        Effect.provideService(KernelClient, KernelClient.of(recordingClient(kernel, calls))),
        Effect.provide(FocusedThread.layer),
      )
      assert.deepStrictEqual(calls, [{ operation: 'goals.get', input: { threadId: 'thread-42' } }])
      assert.notInclude(JSON.stringify(calls), '{threadId}')
    }),
  )

  it.effect('uses withoutThread while no thread is focused, and fills the real id once one is', () =>
    Effect.gen(function* () {
      document.documentElement.removeAttribute('data-focused-thread')
      const kernel = yield* makeKernel()
      const calls: Array<{ readonly operation: string; readonly input: Schema.Json }> = []
      const run = StatusItemAnswers.of(budgets).pipe(
        Stream.take(1),
        Stream.runCollect,
        Effect.provideService(KernelClient, KernelClient.of(recordingClient(kernel, calls))),
        Effect.provide(FocusedThread.layer),
      )
      yield* run
      assert.deepStrictEqual(calls, [{ operation: 'budgets.status', input: {} }])

      calls.length = 0
      document.documentElement.setAttribute('data-focused-thread', 'thread-42')
      const focusedKernel = yield* makeKernel()
      yield* StatusItemAnswers.of(budgets).pipe(
        Stream.take(1),
        Stream.runCollect,
        Effect.provideService(KernelClient, KernelClient.of(recordingClient(focusedKernel, calls))),
        Effect.provide(FocusedThread.layer),
      )
      assert.deepStrictEqual(calls, [{ operation: 'budgets.status', input: { thread: 'thread-42' } }])
    }),
  )
})
