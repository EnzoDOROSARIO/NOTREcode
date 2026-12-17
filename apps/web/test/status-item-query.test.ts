// @vitest-environment happy-dom
import * as NodeSocket from '@effect/platform-node/NodeSocket'
import { assert, describe, it } from '@effect/vitest'
import { contribute } from '@notrecode/kernel/contribution'
import { makeKernel } from '@notrecode/kernel/kernel'
import { Kernel } from '@notrecode/kernel/kernel-service'
import { defineOperation } from '@notrecode/kernel/operation'
import { definePlugin } from '@notrecode/kernel/plugin'
import type { StatusItem } from '@notrecode/runtime-contracts/status-items'
import { type Authenticated, layerStaticTokens, serve } from '@notrecode/transport'
import { connect } from '@notrecode/transport/client'
import { KernelClient } from '@notrecode/web-plugin/client'
import { FocusedThread } from '@notrecode/web-plugin/focused-thread'
import { StatusItemAnswers } from '@notrecode/web-plugin/status-item'
import { Effect, Ref, Schema, Stream } from 'effect'

/**
 * A status item's declared query input is a template (`{threadId}`): the web bar must fill it from the focused thread
 * instead of sending the literal placeholder, and must use `withoutThread` (or send nothing) while no thread is focused.
 */

const goalsOperation = defineOperation({
  id: 'status-item.goal',
  kind: 'query',
  input: Schema.Struct({ threadId: Schema.optionalKey(Schema.String) }),
  output: Schema.Struct({ goal: Schema.Null, events: Schema.Array(Schema.Json) }),
})

const budgetsOperation = defineOperation({
  id: 'status-item.budget',
  kind: 'query',
  input: Schema.Struct({ thread: Schema.optionalKey(Schema.String) }),
  output: Schema.Array(Schema.Json),
})

const goals: StatusItem = {
  _tag: 'StatusItem',
  plugin: 'status-item-fixture',
  id: 'goal',
  title: 'Goal',
  query: { operation: goalsOperation.id, input: { threadId: '{threadId}' } },
  label: ['goal {goal.rounds}/{goal.maxRounds} {goal.phase}'],
}

const budgets: StatusItem = {
  _tag: 'StatusItem',
  plugin: 'status-item-fixture',
  id: 'thread',
  title: 'Budget',
  query: { operation: budgetsOperation.id, input: { thread: '{threadId}' }, withoutThread: {} },
  label: ['budget {0.0}%'],
}

const owner: Authenticated = { participant: { id: 'alice', kind: 'human' }, scope: {} }

const start = Effect.gen(function* () {
  const calls = yield* Ref.make<ReadonlyArray<Schema.Json>>([])
  const record = (entry: Schema.Json) => Ref.update(calls, list => [...list, entry])
  const plugin = definePlugin({
    id: 'status-item-query-fixture',
    version: '1.0.0',
    operations: [goalsOperation, budgetsOperation],
    setup: Effect.succeed([
      contribute(goalsOperation).impl({
        name: 'impl',
        run: input => record({ operation: goalsOperation.id, ...input }).pipe(Effect.as({ goal: null, events: [] })),
      }),
      contribute(budgetsOperation).impl({
        name: 'impl',
        run: input => record({ operation: budgetsOperation.id, ...input }).pipe(Effect.as([])),
      }),
    ]),
  })
  const kernel = yield* makeKernel([plugin])
  const server = yield* serve({ expose: [goalsOperation.id, budgetsOperation.id], port: 0 }).pipe(
    Effect.provideService(Kernel, kernel),
    Effect.provide(layerStaticTokens(new Map([['alice-token', owner]]))),
  )
  const client = yield* connect(server.wsUrl, { token: 'alice-token' })

  return { client, calls }
})

describe('a status item query follows the focused thread', () => {
  it.layer(NodeSocket.layerWebSocketConstructor, { excludeTestServices: true })(it => {
    it.effect('fills {threadId} from the focused thread instead of sending the literal placeholder', () =>
      Effect.gen(function* () {
        document.documentElement.setAttribute('data-focused-thread', 'thread-42')
        const { client, calls } = yield* start
        yield* StatusItemAnswers.of(goals).pipe(
          Stream.take(1),
          Stream.runCollect,
          Effect.provideService(KernelClient, KernelClient.of(client)),
          Effect.provide(FocusedThread.layer),
        )
        assert.deepStrictEqual(yield* Ref.get(calls), [{ operation: goalsOperation.id, threadId: 'thread-42' }])
        assert.notInclude(JSON.stringify(yield* Ref.get(calls)), '{threadId}')
      }),
    )

    it.effect('uses withoutThread while no thread is focused, and fills the real id once one is', () =>
      Effect.gen(function* () {
        document.documentElement.removeAttribute('data-focused-thread')
        const { client, calls } = yield* start
        yield* StatusItemAnswers.of(budgets).pipe(
          Stream.take(1),
          Stream.runCollect,
          Effect.provideService(KernelClient, KernelClient.of(client)),
          Effect.provide(FocusedThread.layer),
        )
        assert.deepStrictEqual(yield* Ref.get(calls), [{ operation: budgetsOperation.id }])

        yield* Ref.set(calls, [])
        document.documentElement.setAttribute('data-focused-thread', 'thread-42')
        yield* StatusItemAnswers.of(budgets).pipe(
          Stream.take(1),
          Stream.runCollect,
          Effect.provideService(KernelClient, KernelClient.of(client)),
          Effect.provide(FocusedThread.layer),
        )
        assert.deepStrictEqual(yield* Ref.get(calls), [{ operation: budgetsOperation.id, thread: 'thread-42' }])
      }),
    )
  })
})
