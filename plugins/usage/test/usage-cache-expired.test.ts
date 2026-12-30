import { SqliteClient } from '@effect/sql-sqlite-node'
import { assert, describe, it } from '@effect/vitest'
import { contribute } from '@notrecode/kernel/contribution'
import { withInvocation } from '@notrecode/kernel/invocation'
import { makeKernel } from '@notrecode/kernel/kernel'
import { Kernel, type KernelShape } from '@notrecode/kernel/kernel-service'
import { definePlugin } from '@notrecode/kernel/plugin'
import { agent } from '@notrecode/kernel-test/invocation'
import { healthPlugin } from '@notrecode/health'
import { healthList } from '@notrecode/runtime-contracts/health'
import { notifyPublish, PublishReceipt } from '@notrecode/runtime-contracts/notifications'
import { usageRecord } from '@notrecode/runtime-contracts/usage'
import { Effect, Layer } from 'effect'
import { TestClock } from 'effect/testing'
import { cacheAlertPass } from '../src/usage-cache-alert.ts'
import type { UsageCacheFalls } from '../src/usage-contracts.ts'
import { usageCacheFalls } from '../src/usage-contracts.ts'
import { makeUsagePlugin } from '../src/usage-plugin.ts'
import { memoryUsageStore } from '../src/usage-store.ts'
import { sqlUsageStore } from '../src/usage-store-sql.ts'

/**
 * The expired-text judgement and its notice. Every model, provider, date, call count and token figure in this file is
 * invented; the amounts keep the shape that matters: a day over the fixed amount is a rise only when it also doubles the
 * usual day, and a bad day never becomes a usual one. Each record is one `usage.record` call, in the SQLite store an
 * installation uses unless a test names the memory store.
 */

const hour = 3_600_000
const minute = 60_000
const day = 86_400_000
const provider = 'example-ai'
const expiredProblem = (model: string) => `Much of the cache of ${model} expired`
const hitProblem = (model: string) => `The cache hit of ${model} fell`

/** 00:00 UTC of a day of November 2026. */
const dayOfNovember = (november: number) => Date.UTC(2026, 10, november)

const noMisses = { newText: 0, compaction: 0, expired: 0, rewritten: 0, firstCall: 0, switched: 0, unclassified: 0 }

let sequence = 0

/**
 * One `usage.record` call of a model: its input is the cached tokens plus the missed ones, so the hit and the misses agree.
 * It is recorded at 01:00 of its day unless `at` names another time.
 */
const burst = (
  kernel: KernelShape,
  input: {
    readonly model: string
    readonly november: number
    readonly at?: number
    readonly thread?: string
    readonly calls?: number
    readonly cached?: number
    readonly expired?: number
    readonly unclassified?: number
    readonly newText?: number
  },
) =>
  Effect.gen(function* () {
    const cached = input.cached ?? 0
    const misses = { ...noMisses, expired: input.expired ?? 0, unclassified: input.unclassified ?? 0, newText: input.newText ?? 0 }
    yield* TestClock.setTime(input.at ?? dayOfNovember(input.november) + hour)
    sequence += 1
    yield* kernel
      .invoke(usageRecord, {
        provider,
        model: input.model,
        inputTokens: cached + misses.expired + misses.unclassified + misses.newText,
        outputTokens: 1,
        cachedTokens: cached,
        costMicros: 1,
        measured: true,
        purpose: 'agent',
        modelCalls: input.calls ?? 1_000,
        cacheMisses: misses,
      })
      .pipe(
        withInvocation(
          agent('agent:a', {
            scope: input.thread === undefined ? {} : { thread: input.thread },
            correlationId: `expired-${sequence}`,
          }),
        ),
      )
  })

/** Usual days: a model at `expired` tokens a day, on each listed UTC day of November. */
const usualDays = (kernel: KernelShape, model: string, days: ReadonlyArray<number>, expired: number) =>
  Effect.forEach(days, november => burst(kernel, { model, november, expired }), { discard: true })

/** The judgement of the UTC day `november` (its last hour is the judged moment, so the whole day counts). */
const judge = (kernel: KernelShape, november: number) => kernel.invoke(usageCacheFalls, { at: dayOfNovember(november) + day - 1 })

const modelNamed = (falls: UsageCacheFalls, model: string) => {
  const found = falls.models.find(each => each.model === model)
  if (found === undefined) assert.fail(`no judged row for ${model}`)
  return found
}

/** The judged day's expired answer of every model, for comparing two stores. */
const expiredOf = (falls: UsageCacheFalls) => falls.models.map(each => [each.model, each.expired] as const)

/** The hit part of the answer, which must not move when older rows are read. */
const hitPartOf = (falls: UsageCacheFalls) =>
  falls.models.map(each => [
    each.provider,
    each.model,
    each.state,
    each.calls,
    each.hit,
    each.usual,
    each.comparedWith,
    each.cause,
    each.threads,
    each.countedDay,
  ])

const acceptingCenter = definePlugin({
  id: 'notification-center-fixture',
  version: '1.0.0',
  operations: [notifyPublish],
  setup: Effect.succeed([contribute(notifyPublish).impl({ name: 'accept', run: () => Effect.succeed(PublishReceipt.make({ _tag: 'Accepted' })) })]),
})

/** One look of the hourly pass at `at` with the given switch, then the open entry of `problem` as `health.list` answers it. */
const look = (kernel: KernelShape, at: number, problem: string, expired: boolean) =>
  Effect.gen(function* () {
    yield* TestClock.setTime(at)
    yield* cacheAlertPass({ expired }).pipe(
      Effect.provideService(Kernel, kernel),
      withInvocation(agent('usage:cache-alert', { scope: {}, correlationId: `usage:cache-alert-${at}` })),
    )
    const { entries } = yield* kernel
      .invoke(healthList, { limit: 1_000 })
      .pipe(withInvocation(agent('usage:cache-alert', { scope: {}, correlationId: 'health' })))

    return entries.find(entry => entry.problem === problem)
  })

const withStore = <A, E, R>(self: Effect.Effect<A, E, R>) =>
  self.pipe(Effect.provide(sqlUsageStore.pipe(Layer.provideMerge(SqliteClient.layer({ filename: ':memory:' })))))

const withMemory = <A, E, R>(self: Effect.Effect<A, E, R>) => self.pipe(Effect.provide(memoryUsageStore))

describe('usage.cacheFalls: expired text', () => {
  it.effect(
    'a day that doubles its usual and passes the amount rises; the three threads with the most expired tokens are named, also when they are not the three with the most missed',
    () =>
      withStore(
        Effect.gen(function* () {
          const kernel = yield* makeKernel([makeUsagePlugin({ cacheAlert: { enabled: false } })])
          // The usual days sit in the seven days before the judged day, so the hit part is judged too (not unknown).
          yield* usualDays(kernel, 'quill-1', [9, 10, 11, 12, 13, 14, 15], 1_000_000)
          // Three threads miss a lot of new text (the most missed); four threads expire 3M, 2M, 1M and 0.5M in the same day.
          for (const [thread, count] of [
            ['th-x1', 5],
            ['th-x2', 5],
            ['th-x3', 5],
          ] as const) {
            for (let index = 0; index < count; index += 1)
              yield* burst(kernel, { model: 'quill-1', november: 16, thread, newText: 1_000_000, at: dayOfNovember(16) + index * minute + hour })
          }
          for (const [thread, count, perCall] of [
            ['th-e1', 3, 1_000_000],
            ['th-e2', 2, 1_000_000],
            ['th-e3', 1, 1_000_000],
            ['th-e4', 1, 500_000],
          ] as const) {
            for (let index = 0; index < count; index += 1)
              yield* burst(kernel, {
                model: 'quill-1',
                november: 16,
                thread,
                expired: perCall,
                at: dayOfNovember(16) + index * minute + 2 * hour,
              })
          }

          const falls = yield* judge(kernel, 16)
          assert.strictEqual(falls.expiredFactor, 2)
          assert.strictEqual(falls.expiredTokens, 5_000_000)
          const expired = modelNamed(falls, 'quill-1').expired
          assert.deepStrictEqual([expired.state, expired.tokens, expired.usualTokens, expired.roseDayBefore], ['risen', 6_500_000, 1_000_000, false])
          assert.deepStrictEqual(
            expired.threads.map(each => [each.thread, each.missedTokens]),
            [
              ['th-e1', 3_000_000],
              ['th-e2', 2_000_000],
              ['th-e3', 1_000_000],
            ],
          )
          // The hit part names the three threads with the most missed tokens, which are not the expired ones.
          assert.deepStrictEqual(
            modelNamed(falls, 'quill-1').threads.map(each => each.thread),
            ['th-x1', 'th-x2', 'th-x3'],
          )
        }),
      ),
  )

  it.effect('a double under the amount, and an amount under double, are usual; exactly double and just over the amount rises', () =>
    withStore(
      Effect.gen(function* () {
        const kernel = yield* makeKernel([makeUsagePlugin({ cacheAlert: { enabled: false } })])
        yield* usualDays(kernel, 'quill-2', [2, 3, 4, 5], 1_000_000)
        yield* burst(kernel, { model: 'quill-2', november: 16, expired: 2_000_000 })
        yield* usualDays(kernel, 'quill-3', [2, 3, 4, 5], 4_000_000)
        yield* burst(kernel, { model: 'quill-3', november: 16, expired: 6_000_000 })
        yield* usualDays(kernel, 'quill-4', [2, 3, 4, 5], 2_600_000)
        yield* burst(kernel, { model: 'quill-4', november: 16, expired: 5_200_000 })

        const falls = yield* judge(kernel, 16)
        assert.strictEqual(modelNamed(falls, 'quill-2').expired.state, 'usual')
        assert.strictEqual(modelNamed(falls, 'quill-3').expired.state, 'usual')
        assert.strictEqual(modelNamed(falls, 'quill-4').expired.state, 'risen')
      }),
    ),
  )

  it.effect('a fourth bad day in a row still rises, with the same usual; an eighth one too', () =>
    withStore(
      Effect.gen(function* () {
        const kernel = yield* makeKernel([makeUsagePlugin({ cacheAlert: { enabled: false } })])
        yield* usualDays(kernel, 'quill-5', [2, 3, 4, 5], 2_000_000)
        yield* usualDays(kernel, 'quill-5', [6, 7, 8, 9], 6_000_000)
        const usualOfEach: Array<[string, number | null]> = []
        for (const november of [6, 7, 8, 9]) {
          const expired = modelNamed(yield* judge(kernel, november), 'quill-5').expired
          usualOfEach.push([expired.state, expired.usualTokens])
        }
        assert.deepStrictEqual(usualOfEach, [
          ['risen', 2_000_000],
          ['risen', 2_000_000],
          ['risen', 2_000_000],
          ['risen', 2_000_000],
        ])

        yield* usualDays(kernel, 'quill-6', [2, 3, 4, 5], 2_000_000)
        yield* usualDays(kernel, 'quill-6', [6, 7, 8, 9, 10, 11, 12, 13], 6_000_000)
        const eighth = modelNamed(yield* judge(kernel, 13), 'quill-6').expired
        assert.deepStrictEqual([eighth.state, eighth.usualTokens], ['risen', 2_000_000])
      }),
    ),
  )

  it.effect('days with mostly unclassified misses are not usual days: with only two others, the judged day is unknown', () =>
    withStore(
      Effect.gen(function* () {
        const kernel = yield* makeKernel([makeUsagePlugin({ cacheAlert: { enabled: false } })])
        yield* Effect.forEach([2, 3, 4, 5], november => burst(kernel, { model: 'quill-7', november, unclassified: 2_000_000 }), { discard: true })
        yield* usualDays(kernel, 'quill-7', [6, 7], 2_000_000)
        yield* burst(kernel, { model: 'quill-7', november: 16, expired: 6_000_000 })
        const expired = modelNamed(yield* judge(kernel, 16), 'quill-7').expired
        assert.deepStrictEqual([expired.state, expired.usualTokens], ['unknown', null])
      }),
    ),
  )

  it.effect('a judged day under the calls minimum still rises on the amount, and a prior day under the minimum is not a usual day', () =>
    withStore(
      Effect.gen(function* () {
        const kernel = yield* makeKernel([makeUsagePlugin({ cacheAlert: { enabled: false } })])
        yield* usualDays(kernel, 'quill-8', [2, 3, 4], 2_000_000)
        yield* burst(kernel, { model: 'quill-8', november: 16, calls: 300, expired: 6_000_000 })
        const low = modelNamed(yield* judge(kernel, 16), 'quill-8').expired
        assert.deepStrictEqual([low.state, low.usualTokens], ['risen', 2_000_000])

        yield* usualDays(kernel, 'quill-9', [2, 3], 2_000_000)
        yield* burst(kernel, { model: 'quill-9', november: 4, calls: 300, expired: 40_000_000 })
        yield* burst(kernel, { model: 'quill-9', november: 16, expired: 6_000_000 })
        const quiet = modelNamed(yield* judge(kernel, 16), 'quill-9').expired
        assert.strictEqual(quiet.state, 'unknown')
      }),
    ),
  )

  it.effect(
    'the notice: one notice for a rise across midnight and a quiet morning, recovered only on the second day after it ended, and a later rise notifies again',
    () =>
      withStore(
        Effect.gen(function* () {
          const kernel = yield* makeKernel([makeUsagePlugin({ cacheAlert: { enabled: false } }), healthPlugin({ notifyAfter: 1 }), acceptingCenter])
          const problem = expiredProblem('cask-1')
          const notices = new Set<number>()
          const looked = (at: number) =>
            look(kernel, at, problem, true).pipe(Effect.tap(entry => Effect.sync(() => entry?.notifiedAt == null || notices.add(entry.notifiedAt))))

          yield* usualDays(kernel, 'cask-1', [2, 3, 4, 5], 2_000_000)
          yield* burst(kernel, { model: 'cask-1', november: 10, expired: 6_000_000 })
          assert.isDefined(yield* looked(dayOfNovember(10) + 3 * hour))
          assert.isDefined(yield* looked(dayOfNovember(10) + 23 * hour))
          // Midnight: the day has no call yet, and the rise of the day before keeps the entry open.
          assert.isDefined(yield* looked(dayOfNovember(11) + 30 * minute))
          yield* burst(kernel, { model: 'cask-1', november: 11, expired: 6_000_000, at: dayOfNovember(11) + 10 * hour })
          assert.isDefined(yield* looked(dayOfNovember(11) + 11 * hour))
          assert.isDefined(yield* looked(dayOfNovember(12) + 30 * minute))
          yield* burst(kernel, { model: 'cask-1', november: 12, expired: 2_000_000, at: dayOfNovember(12) + 10 * hour })
          // The day after the rise ended: still open. The second day after: recovered.
          assert.isDefined(yield* looked(dayOfNovember(12) + 12 * hour))
          assert.isUndefined(yield* looked(dayOfNovember(13) + 30 * minute))
          assert.lengthOf([...notices], 1)

          // A later rise notifies again.
          yield* burst(kernel, { model: 'cask-1', november: 16, expired: 6_000_000, at: dayOfNovember(16) + 10 * hour })
          assert.isDefined(yield* looked(dayOfNovember(16) + 11 * hour))
          assert.lengthOf([...notices], 2)
        }),
      ),
  )

  it.effect('a rise on a day under the calls minimum keeps its notice open across midnight, and gives one notice in all', () =>
    withStore(
      Effect.gen(function* () {
        const kernel = yield* makeKernel([makeUsagePlugin({ cacheAlert: { enabled: false } }), healthPlugin({ notifyAfter: 1 }), acceptingCenter])
        const problem = expiredProblem('cask-5')
        const notices = new Set<number>()
        const looked = (at: number) =>
          look(kernel, at, problem, true).pipe(Effect.tap(entry => Effect.sync(() => entry?.notifiedAt == null || notices.add(entry.notifiedAt))))

        yield* usualDays(kernel, 'cask-5', [9, 10, 11, 12, 13, 14, 15], 1_000_000)
        // 16 Nov: 300 calls, under the minimum, with 6M expired: the judged day still rises on the amount.
        yield* burst(kernel, { model: 'cask-5', november: 16, calls: 300, expired: 6_000_000, at: dayOfNovember(16) + hour })
        assert.isDefined(yield* looked(dayOfNovember(16) + 10 * hour))
        // Midnight: no call on 17 Nov yet. The rise of 16 Nov keeps the entry open.
        assert.isDefined(yield* looked(dayOfNovember(17) + 15 * minute))
        yield* burst(kernel, { model: 'cask-5', november: 17, calls: 300, expired: 6_000_000, at: dayOfNovember(17) + 10 * hour })
        assert.isDefined(yield* looked(dayOfNovember(17) + 11 * hour))
        assert.strictEqual(notices.size, 1)
      }),
    ),
  )

  it.effect('the same after midnight when the last day with 500 calls or more is over three days old: still open, one notice in all', () =>
    withStore(
      Effect.gen(function* () {
        const kernel = yield* makeKernel([makeUsagePlugin({ cacheAlert: { enabled: false } }), healthPlugin({ notifyAfter: 1 }), acceptingCenter])
        const problem = expiredProblem('cask-6')
        const notices = new Set<number>()
        const looked = (at: number) =>
          look(kernel, at, problem, true).pipe(Effect.tap(entry => Effect.sync(() => entry?.notifiedAt == null || notices.add(entry.notifiedAt))))

        // The last counted day is 11 Nov: on 17 Nov it is over three days old.
        yield* usualDays(kernel, 'cask-6', [8, 9, 10, 11], 1_000_000)
        yield* burst(kernel, { model: 'cask-6', november: 16, calls: 300, expired: 6_000_000, at: dayOfNovember(16) + hour })
        assert.isDefined(yield* looked(dayOfNovember(16) + 10 * hour))
        // Midnight: no call on 17 Nov yet. The rise of 16 Nov keeps the entry open although no counted day is recent.
        assert.isDefined(yield* looked(dayOfNovember(17) + 15 * minute))
        yield* burst(kernel, { model: 'cask-6', november: 17, calls: 300, expired: 6_000_000, at: dayOfNovember(17) + 10 * hour })
        assert.isDefined(yield* looked(dayOfNovember(17) + 11 * hour))
        assert.strictEqual(notices.size, 1)
      }),
    ),
  )

  it.effect('with the switch off the pass says nothing, and an open entry of the problem is closed on the next look', () =>
    withStore(
      Effect.gen(function* () {
        const kernel = yield* makeKernel([makeUsagePlugin({ cacheAlert: { enabled: false } }), healthPlugin({ notifyAfter: 1 }), acceptingCenter])
        yield* usualDays(kernel, 'cask-2', [2, 3, 4, 5], 2_000_000)
        yield* burst(kernel, { model: 'cask-2', november: 10, expired: 6_000_000 })
        assert.isUndefined(yield* look(kernel, dayOfNovember(10) + 3 * hour, expiredProblem('cask-2'), false))

        yield* usualDays(kernel, 'cask-3', [2, 3, 4, 5], 2_000_000)
        yield* burst(kernel, { model: 'cask-3', november: 10, expired: 6_000_000 })
        assert.isDefined(yield* look(kernel, dayOfNovember(10) + 3 * hour, expiredProblem('cask-3'), true))
        assert.isUndefined(yield* look(kernel, dayOfNovember(10) + 4 * hour, expiredProblem('cask-3'), false))
      }),
    ),
  )

  it.effect('the hit part answers the same with rows 8 to 14 days old in the store as without them', () =>
    withStore(
      Effect.gen(function* () {
        const kernel = yield* makeKernel([makeUsagePlugin({ cacheAlert: { enabled: false } })])
        for (const november of [10, 11, 12, 13, 14, 15]) {
          yield* burst(kernel, { model: 'lynx-2', november, cached: 900_000, newText: 100_000 })
          yield* burst(kernel, { model: 'lynx-3', november, calls: 2_000, cached: 900_000, newText: 100_000 })
        }
        yield* burst(kernel, { model: 'lynx-2', november: 16, cached: 600_000, newText: 400_000 })
        yield* burst(kernel, { model: 'lynx-3', november: 16, calls: 2_000, cached: 900_000, newText: 100_000 })
        const before = yield* judge(kernel, 16)

        for (const november of [2, 3, 4, 5, 6, 7, 8]) {
          yield* burst(kernel, { model: 'lynx-2', november, cached: 400_000, newText: 600_000 })
          yield* burst(kernel, { model: 'lynx-old', november, calls: 2_000, cached: 100_000, newText: 900_000 })
        }
        const after = yield* judge(kernel, 16)

        assert.deepStrictEqual(hitPartOf(after), hitPartOf(before))
        assert.notInclude(
          after.models.map(each => each.model),
          'lynx-old',
        )
      }),
    ),
  )

  it.effect('a hit fall and an expired rise on the same model are two entries, and closing one leaves the other open', () =>
    withStore(
      Effect.gen(function* () {
        const kernel = yield* makeKernel([makeUsagePlugin({ cacheAlert: { enabled: false } }), healthPlugin({ notifyAfter: 1 }), acceptingCenter])
        // Usual days: 90% hit, 200,000 tokens expired a day. Judged 16 Nov: 40% hit, 6,000,000 expired.
        for (const november of [10, 11, 12, 13, 14, 15]) {
          yield* burst(kernel, { model: 'lynx-1', november, cached: 3_600_000, newText: 200_000, expired: 200_000 })
        }
        yield* burst(kernel, { model: 'lynx-1', november: 16, cached: 4_000_000, expired: 6_000_000 })
        assert.isDefined(yield* look(kernel, dayOfNovember(16) + 3 * hour, hitProblem('lynx-1'), true))
        assert.isDefined(yield* look(kernel, dayOfNovember(16) + 3 * hour, expiredProblem('lynx-1'), true))

        // 17 Nov: the hit is back to 90%, the expired text is ordinary; the rise of the day before keeps the expired entry open.
        yield* burst(kernel, { model: 'lynx-1', november: 17, cached: 3_600_000, newText: 200_000, expired: 200_000 })
        assert.isUndefined(yield* look(kernel, dayOfNovember(17) + 3 * hour, hitProblem('lynx-1'), true))
        assert.isDefined(yield* look(kernel, dayOfNovember(17) + 3 * hour, expiredProblem('lynx-1'), true))
      }),
    ),
  )

  it.effect('the memory store and the SQL store give the same expired answer for the rise of the first test', () => {
    const scenario = (kernel: KernelShape) =>
      Effect.gen(function* () {
        yield* usualDays(kernel, 'quill-1', [2, 3, 4, 5], 1_000_000)
        for (const [thread, count] of [
          ['th-x1', 5],
          ['th-x2', 5],
          ['th-x3', 5],
        ] as const) {
          for (let index = 0; index < count; index += 1)
            yield* burst(kernel, { model: 'quill-1', november: 16, thread, newText: 1_000_000, at: dayOfNovember(16) + index * minute + hour })
        }
        for (const [thread, count, perCall] of [
          ['th-e1', 3, 1_000_000],
          ['th-e2', 2, 1_000_000],
          ['th-e3', 1, 1_000_000],
          ['th-e4', 1, 500_000],
        ] as const) {
          for (let index = 0; index < count; index += 1)
            yield* burst(kernel, { model: 'quill-1', november: 16, thread, expired: perCall, at: dayOfNovember(16) + index * minute + 2 * hour })
        }

        return expiredOf(yield* judge(kernel, 16))
      })
    return Effect.gen(function* () {
      const sql = yield* withStore(
        Effect.gen(function* () {
          return yield* scenario(yield* makeKernel([makeUsagePlugin({ cacheAlert: { enabled: false } })]))
        }),
      )
      const memory = yield* withMemory(
        Effect.gen(function* () {
          return yield* scenario(yield* makeKernel([makeUsagePlugin({ cacheAlert: { enabled: false } })]))
        }),
      )
      assert.deepStrictEqual(memory, sql)
    })
  })
})
