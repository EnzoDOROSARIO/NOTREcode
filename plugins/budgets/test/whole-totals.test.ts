import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { makeKernel } from '@notrecode/kernel/kernel'
import { usageRecord } from '@notrecode/runtime-contracts/usage'
import { SqlitePlatform } from '@notrecode/storage/platform-sqlite'
import { usagePlugin } from '@notrecode/usage'
import { memoryUsageStore } from '@notrecode/usage/store'
import { Effect, Layer } from 'effect'
import { budgetsPlugin, budgetsStatus } from '../src/index.ts'

describe('a token budget', () => {
  // A row's input holds its cache reads and writes, and its output the reasoning: adding a part again would count it twice.
  it.live('spends the whole prompt and the whole answer once, never their cached or reasoning part again', () =>
    Effect.gen(function* () {
      const kernel = yield* makeKernel([
        usagePlugin,
        budgetsPlugin({ budgets: [{ id: 'daily', scope: 'installation', metric: 'tokens', window: 'day', limit: 10_000 }] }),
      ])
      yield* kernel.invoke(usageRecord, {
        provider: 'opencode',
        model: 'm',
        inputTokens: 1_000,
        cachedTokens: 700,
        cacheWriteTokens: 100,
        outputTokens: 50,
        reasoningTokens: 20,
        costMicros: 0,
        measured: true,
      })
      const [status] = yield* kernel.invoke(budgetsStatus, { id: 'daily' })
      assert.strictEqual(status?.spent, 1_050)
    }).pipe(Effect.provide(Layer.mergeAll(NodeServices.layer, SqlitePlatform.node({ filename: ':memory:' }), memoryUsageStore))),
  )
})
