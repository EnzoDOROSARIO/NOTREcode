import { SqliteClient } from '@effect/sql-sqlite-node'
import { assert, describe, it } from '@effect/vitest'
import { definePlugin, makeKernel } from '@maocode/kernel'
import { runKind, runsPlugin, runsStart } from '@maocode/runs'
import { Effect, Layer, Schema } from 'effect'
import { memoryUsageStore, sqlUsageStore, type UsageRecordInput, UsageStore, usagePlugin, usageRecord, usageThread } from '../src/index.ts'
import { asBuilder } from './fixtures.ts'

/**
 * `usage.thread`: the meter line's figures as one read, so the web, `mao usage thread` and an agent get the same
 * numbers. Turns are counted from the runs plugin's journal; steps, tokens, cache hit and cost from the usage store.
 */

/** A stand-in agent turn: a run of the kind the agent loop starts, which does nothing but finish. */
const turns = definePlugin({
  id: 'turns',
  version: '1.0.0',
  setup: Effect.succeed(
    runKind({
      kind: 'agent.turn',
      description: 'One scripted turn.',
      input: Schema.Struct({}),
      output: Schema.Struct({}),
      run: () => Effect.succeed({}),
    }),
  ),
})

const call = (overrides: Partial<UsageRecordInput>): UsageRecordInput => ({
  provider: 'scripted',
  model: 'small',
  inputTokens: 100,
  outputTokens: 20,
  cachedTokens: 40,
  cacheWriteTokens: 0,
  costMicros: 1_500,
  measured: true,
  ...overrides,
})

const stores: ReadonlyArray<readonly [string, () => Layer.Layer<UsageStore, unknown>]> = [
  ['memory', () => memoryUsageStore],
  ['sql', () => sqlUsageStore.pipe(Layer.provide(SqliteClient.layer({ filename: ':memory:' })))],
]

describe.each(stores)('usage.thread on the %s store', (_, store) => {
  it.effect("counts a thread's turns from the runs journal and totals its recorded calls", () =>
    Effect.gen(function* () {
      const kernel = yield* makeKernel([runsPlugin(), turns, usagePlugin])
      for (const threadId of ['th-1', 'th-1', 'th-2']) yield* kernel.invoke(runsStart, { kind: 'agent.turn', input: {}, threadId }).pipe(asBuilder)
      yield* kernel.invoke(usageRecord, call({ thread: 'th-1' }))
      yield* kernel.invoke(usageRecord, call({ thread: 'th-1', inputTokens: 300, cachedTokens: 260, costMicros: 500 }))
      yield* kernel.invoke(usageRecord, call({ thread: 'th-2', costMicros: 9_999 }))

      assert.deepStrictEqual(yield* kernel.invoke(usageThread, { threadId: 'th-1' }), {
        turns: 2,
        steps: 2,
        tokens: 440,
        // 300 of 400 input tokens came from the cache.
        cacheHit: 75,
        costMicros: 2_000,
      })
      // A thread nothing ran in costs nothing yet, and has no cache rate to show.
      assert.deepStrictEqual(yield* kernel.invoke(usageThread, { threadId: 'th-none' }), { turns: 0, steps: 0, tokens: 0, cacheHit: null, costMicros: 0 })
    }).pipe(Effect.provide(Layer.merge(store(), SqliteClient.layer({ filename: ':memory:' })))),
  )

  it.effect('without the runs plugin the turns are unknown, never a zero, and the usage figures still answer', () =>
    Effect.gen(function* () {
      const kernel = yield* makeKernel([usagePlugin])
      yield* kernel.invoke(usageRecord, call({ thread: 'th-1' }))
      assert.deepStrictEqual(yield* kernel.invoke(usageThread, { threadId: 'th-1' }), { turns: null, steps: 1, tokens: 120, cacheHit: 40, costMicros: 1_500 })
    }).pipe(Effect.provide(store())),
  )
})
