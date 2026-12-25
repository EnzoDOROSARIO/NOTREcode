import { SqliteClient } from '@effect/sql-sqlite-node'
import { assert, describe, it } from '@effect/vitest'
import { contribute } from '@notrecode/kernel/contribution'
import { makeKernel } from '@notrecode/kernel/kernel'
import { defineOperation } from '@notrecode/kernel/operation'
import { definePlugin } from '@notrecode/kernel/plugin'
import { RunNotFound } from '@notrecode/runs/contracts'
import { Effect, Fiber, Layer, Schema } from 'effect'
import { TestClock } from 'effect/testing'
import { usageThreadTiming } from '../src/usage-contracts.ts'
import { usagePlugin } from '../src/usage-plugin.ts'
import { memoryUsageStore, UsageStore } from '../src/usage-store.ts'
import { sqlUsageStore } from '../src/usage-store-sql.ts'

/**
 * 2026-12-25, live: one `usage.threadTiming` of a long thread held the server for 3.2 s. It listed 1,000 runs and opened the
 * journal of each. What it reads is counted here, on runs the test writes.
 */
interface Run {
  readonly runId: string
  readonly kind: string
  readonly ended: boolean
  readonly createdAt: number
  readonly updatedAt: number
}

const RunRow = Schema.Struct({ runId: Schema.String, kind: Schema.String, ended: Schema.Boolean, createdAt: Schema.Number, updatedAt: Schema.Number })
const changedSince = defineOperation({
  id: 'runs.changedSince',
  kind: 'query',
  description: 'The runs of the test, in the order of the real one.',
  input: Schema.Struct({ threadId: Schema.String, after: Schema.Struct({ updatedAt: Schema.Number, runId: Schema.String }), limit: Schema.Number }),
  output: Schema.Array(RunRow),
})
// What the old read asked, so the test says how much it read and not that an operation is missing.
const list = defineOperation({
  id: 'runs.list',
  kind: 'query',
  description: 'The runs of the test.',
  input: Schema.Struct({ threadId: Schema.String, kind: Schema.optionalKey(Schema.String), limit: Schema.Number }),
  output: Schema.Array(RunRow),
})
const timeline = defineOperation({
  id: 'runs.timeline',
  kind: 'query',
  description: 'A turn that worked its whole time, half of it in a tool.',
  input: Schema.Struct({ runId: Schema.String }),
  output: Schema.Json,
  error: RunNotFound,
})
const messages = defineOperation({
  id: 'messages.list',
  kind: 'query',
  description: 'A call of one second.',
  input: Schema.Json,
  output: Schema.Json,
  error: Schema.Struct({ message: Schema.String }),
})

const makeRuns = () => {
  const runs = new Map<string, Run>()
  const seen = { rows: 0, opened: Array<string>(), unreadable: false }
  const plugin = definePlugin({
    id: 'test-runs',
    version: '1.0.0',
    operations: [changedSince, list, timeline, messages],
    setup: Effect.succeed([
      contribute(changedSince).impl({
        name: 'test',
        run: ({ after, limit }) =>
          Effect.sync(() => {
            const rows = [...runs.values()]
              .filter(run => run.updatedAt > after.updatedAt || (run.updatedAt === after.updatedAt && run.runId > after.runId))
              .toSorted((left, right) => left.updatedAt - right.updatedAt || (left.runId < right.runId ? -1 : 1))
              .slice(0, limit)
            seen.rows += rows.length
            return rows
          }),
      }),
      contribute(list).impl({
        name: 'test',
        run: ({ kind }) =>
          Effect.sync(() => {
            const rows = [...runs.values()].filter(run => kind === undefined || run.kind === kind)
            seen.rows += rows.length
            return rows
          }),
      }),
      contribute(timeline).impl({
        name: 'test',
        run: ({ runId }) =>
          Effect.suspend(() => {
            seen.opened.push(runId)
            const run = runs.get(runId)
            if (run === undefined) return Effect.fail(new RunNotFound({ runId, message: 'gone' }))
            const activeMs = run.updatedAt - run.createdAt
            return Effect.succeed({ activeMs, waitingMs: 0, entries: [{ kind: 'activity', name: 'step:0:tool:0:fs.read', durationMillis: activeMs / 2 }] })
          }),
      }),
      contribute(messages).impl({
        name: 'test',
        run: () =>
          Effect.suspend(() =>
            seen.unreadable
              ? Effect.fail({ message: 'not now' })
              : Effect.succeed({
                  messages: [
                    { at: 1_000, parts: [{ _tag: 'ToolCall', callId: 'c1' }] },
                    { at: 2_000, parts: [{ _tag: 'ToolResult', callId: 'c1' }] },
                  ],
                  next: null,
                }),
          ),
      }),
    ]),
  })
  const write = (run: Partial<Run> & { readonly runId: string }) =>
    runs.set(run.runId, { kind: 'agent.turn', ended: true, createdAt: 0, updatedAt: 100, ...run })
  const forget = () => Object.assign(seen, { rows: 0, opened: [] })

  return { runs, seen, plugin, write, forget }
}

const stores: ReadonlyArray<readonly [string, () => Layer.Layer<UsageStore, unknown>]> = [
  ['memory', () => memoryUsageStore],
  ['sql', () => sqlUsageStore.pipe(Layer.provide(SqliteClient.layer({ filename: ':memory:' })))],
]

describe.each(stores)('the kept times of turns on the %s store', (_, store) => {
  it.effect('a second opening of a long thread reads only what changed since', () =>
    Effect.gen(function* () {
      const test = makeRuns()
      // 300 turns of 100 ms each, several in one instant, and as many runs that are no turn.
      for (let index = 0; index < 300; index++) {
        const at = 1_000 + Math.floor(index / 4)
        test.write({ runId: `turn-${index}`, createdAt: at - 100, updatedAt: at })
        test.write({ runId: `other-${index}`, kind: 'shell.run', updatedAt: at })
      }
      const kernel = yield* makeKernel([test.plugin, usagePlugin])
      const timing = kernel.invoke(usageThreadTiming, { threadId: 'th-1' })
      yield* TestClock.adjust('1 minute')
      assert.deepInclude(yield* timing, { activeMs: 30_000, turnMs: 30_000, toolMs: 15_000 })
      test.forget()

      test.write({ runId: 'turn-new', createdAt: 50_000, updatedAt: 50_100 })
      assert.deepInclude(yield* timing, { activeMs: 30_100, toolMs: 15_050 })
      assert.isAtMost(test.seen.rows, 1)
      assert.deepStrictEqual(test.seen.opened, ['turn-new'])
      test.forget()

      assert.deepInclude(yield* timing, { activeMs: 30_100, toolMs: 15_050 })
      assert.deepInclude(test.seen, { rows: 0, opened: [] })
    }).pipe(Effect.provide(store())),
  )

  it.effect('a running turn is measured at each opening, and a retried one replaces its times', () =>
    Effect.gen(function* () {
      const test = makeRuns()
      const kernel = yield* makeKernel([test.plugin, usagePlugin])
      const activeMs = Effect.map(kernel.invoke(usageThreadTiming, { threadId: 'th-1' }), timing => timing.activeMs)
      yield* TestClock.adjust('1 minute')
      test.write({ runId: 'ended', updatedAt: 100 })
      test.write({ runId: 'running', ended: false, updatedAt: 200 })
      assert.strictEqual(yield* activeMs, 300)
      test.forget()
      assert.strictEqual(yield* activeMs, 300)
      assert.deepStrictEqual(test.seen.opened, ['running'])

      test.write({ runId: 'running', updatedAt: 500 })
      test.write({ runId: 'ended', updatedAt: 600 })
      assert.strictEqual(yield* activeMs, 1_100)
      // A deleted run keeps the times it was read with; one that never ended has none.
      test.write({ runId: 'lost', ended: false, updatedAt: 700 })
      assert.strictEqual(yield* activeMs, 1_800)
      test.runs.clear()
      assert.strictEqual(yield* activeMs, 1_100)
      test.forget()
      assert.strictEqual(yield* activeMs, 1_100)
      assert.isEmpty(test.seen.opened)
    }).pipe(Effect.provide(store())),
  )

  it.effect('a run written late with the same time and a smaller id is still found', () =>
    Effect.gen(function* () {
      const test = makeRuns()
      const kernel = yield* makeKernel([test.plugin, usagePlugin])
      const activeMs = Effect.map(kernel.invoke(usageThreadTiming, { threadId: 'th-1' }), timing => timing.activeMs)
      yield* TestClock.adjust('1 minute')
      test.write({ runId: 'b', createdAt: 59_900, updatedAt: 60_000 })
      assert.strictEqual(yield* activeMs, 100)
      test.write({ runId: 'a', createdAt: 59_900, updatedAt: 60_000 })
      assert.strictEqual(yield* activeMs, 200)
      assert.strictEqual(yield* activeMs, 200)
    }).pipe(Effect.provide(store())),
  )

  it.effect("a CLI turn whose messages cannot be read counts its time, and its tools' as soon as they can", () =>
    Effect.gen(function* () {
      const test = makeRuns()
      const kernel = yield* makeKernel([test.plugin, usagePlugin])
      const timing = kernel.invoke(usageThreadTiming, { threadId: 'th-1' })
      yield* TestClock.adjust('1 minute')
      test.write({ runId: 'cli', kind: 'agent.external.claude-code', updatedAt: 3_000 })
      test.write({ runId: 'cli-wait', kind: 'agent.external.claude-code.background', updatedAt: 9_000 })
      test.seen.unreadable = true
      assert.deepInclude(yield* timing, { activeMs: 3_000, toolMs: 0 })
      test.seen.unreadable = false
      assert.deepInclude(yield* timing, { activeMs: 3_000, toolMs: 1_000 })
    }).pipe(Effect.provide(store())),
  )

  it.effect('a first opening that is stopped goes on where it was', () =>
    Effect.gen(function* () {
      const test = makeRuns()
      for (let index = 0; index < 100; index++) test.write({ runId: `turn-${index}`, createdAt: index, updatedAt: 1_000 + index })
      const kernel = yield* makeKernel([test.plugin, usagePlugin])
      const timing = kernel.invoke(usageThreadTiming, { threadId: 'th-1' })
      yield* TestClock.adjust('1 minute')
      const first = yield* Effect.forkChild(timing)
      while (test.seen.opened.length < 60) yield* Effect.yieldNow
      yield* Fiber.interrupt(first)
      test.forget()
      assert.deepInclude(yield* timing, { activeMs: 100_000 })
      assert.isAtMost(test.seen.opened.length, 50)
    }).pipe(Effect.provide(store())),
  )
})
