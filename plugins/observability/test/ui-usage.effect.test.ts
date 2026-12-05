// @vitest-environment happy-dom
import { HtmlLocator, HtmlScene } from '@effect/ui/html/testing'
import { Locator, Story } from '@effect/ui/testing'
import { assert, describe, it } from '@effect/vitest'
import { type KernelShape, makeKernel } from '@maocode/kernel'
import { sqlUsageStore, usagePlugin, usageRecord, usageReport, type UsageRecordInput } from '@maocode/observability'
import { SqliteClient } from '@effect/sql-sqlite-node'
import { Effect, Layer } from 'effect'
import { LoadUsage, UsageEvents, UsageMessage, UsageNoDeps, usageUrl } from '../src/ui/usage.ts'

/**
 * Settings › Usage (owner ask O2, `plugins/observability/README.md`): the breakdowns the owner asked for — provider, account,
 * model, project — drawn from the aggregation the store really answers, inside the window the island asked for.
 *
 * The store is real: `usage.record` writes rows through the usage plugin into SQLite on a temp file, and this test builds
 * each screen from the report `usage.report` answers there. No fixture stands in for a number, so a break in the
 * aggregation, in migration 003 or in the view fails here.
 */

/** A record write over a real kernel. */
const call = (overrides: Partial<UsageRecordInput>): UsageRecordInput => ({
  provider: 'anthropic',
  model: 'anthropic/opus',
  inputTokens: 100,
  outputTokens: 10,
  cachedTokens: 0,
  costMicros: 1_000_000,
  measured: true,
  ...overrides,
})

/**
 * The real SQLite usage store, in memory and migrated when it builds. A test provides it around its whole body: the
 * store's connection lives in that scope, so a kernel built outside it would answer no read at all.
 */
const store = Layer.orDie(sqlUsageStore.pipe(Layer.provide(SqliteClient.layer({ filename: ':memory:' }))))

/**
 * A kernel over that store. Call it inside a body the `store` layer wraps.
 * SAFETY: `makeKernel` builds the runner's full kernel; these tests drive only `usage.record` and `usage.report`, the
 * two operations it carries here, which is the whole `KernelShape` surface they read.
 */
const realKernel = Effect.map(makeKernel([usagePlugin]), kernel => kernel as KernelShape)

/** Two providers, two accounts, two projects, one estimated call. */
const seed = (kernel: KernelShape) =>
  Effect.gen(function* () {
    yield* kernel.invoke(
      usageRecord,
      call({ provider: 'anthropic', model: 'anthropic/opus', account: 'claude-work', project: '/src/maocode', costMicros: 3_000_000 }),
    )
    yield* kernel.invoke(
      usageRecord,
      call({ provider: 'anthropic', model: 'anthropic/haiku', account: 'claude-work', project: '/src/maocode', costMicros: 1_000_000, measured: false }),
    )
    yield* kernel.invoke(usageRecord, call({ provider: 'openai', model: 'openai/gpt', account: 'openai-api', project: '/src/web', costMicros: 500_000 }))
  })

/** The screen the island draws for one breakdown, from the report the real store answers. */
const screenOf = (kernel: KernelShape, by: 'provider' | 'account' | 'model' | 'project') =>
  Effect.map(kernel.invoke(usageReport, { groupBy: by }), report =>
    UsageMessage.SucceededLoadUsage({ by, range: '7d', groups: report.groups, titles: {}, now: 1_766_000_000_000 }),
  )

describe('Usage charts over the real aggregation', () => {
  it.effect('draws the provider breakdown the store answered, largest first', () =>
    Effect.gen(function* () {
      const kernel = yield* realKernel
      yield* seed(kernel)
      const s = yield* HtmlScene.make(UsageNoDeps, {})
      s.resolve(usageUrl.reading, usageUrl.defaults)
        .resolve(LoadUsage, yield* screenOf(kernel, 'provider'))
        .expect(Locator.attr('id', 'usage-chart'))
        .toExist()
        .expect(Locator.text('anthropic'))
        .toExist()
        .expect(Locator.text('openai'))
        .toExist()
        // The whole window's cost is the total the island draws above the chart.
        .expect(Locator.attr('id', 'usage-total'))
        .toHaveText('$4.5000 3 calls · 1 estimated')
      // The init read is acknowledged by the resolve above; the rest of the screen asserts on what it drew.
    }).pipe(Effect.provide(store)),
  )

  it.effect('breaks the same rows down by account and names the account that paid', () =>
    Effect.gen(function* () {
      const kernel = yield* realKernel
      yield* seed(kernel)
      const s = yield* HtmlScene.make(UsageNoDeps, {})
      s.resolve(usageUrl.reading, usageUrl.defaults)
        .resolve(LoadUsage, yield* screenOf(kernel, 'account'))
        .expect(Locator.text('claude-work'))
        .toExist()
        .expect(Locator.text('openai-api'))
        .toExist()
        .expect(Locator.attr('id', 'usage-by-account'))
        .toHaveAttribute('aria-pressed', 'true')
    }).pipe(Effect.provide(store)),
  )

  it.effect('breaks the same rows down by project, and a row with no project says so instead of inventing one', () =>
    Effect.gen(function* () {
      const kernel = yield* realKernel
      yield* seed(kernel)
      yield* kernel.invoke(usageRecord, call({ provider: 'scripted', model: 'scripted/default', costMicros: 7 }))
      const s = yield* HtmlScene.make(UsageNoDeps, {})
      s.resolve(usageUrl.reading, usageUrl.defaults)
        .resolve(LoadUsage, yield* screenOf(kernel, 'project'))
        .expect(Locator.text('/src/maocode'))
        .toExist()
        .expect(Locator.text('/src/web'))
        .toExist()
        .expect(Locator.text('No project'))
        .toExist()
    }).pipe(Effect.provide(store)),
  )

  it.effect('breaks the same rows down by model, so a fallback shows the model that answered', () =>
    Effect.gen(function* () {
      const kernel = yield* realKernel
      yield* seed(kernel)
      const s = yield* HtmlScene.make(UsageNoDeps, {})
      s.resolve(usageUrl.reading, usageUrl.defaults)
        .resolve(LoadUsage, yield* screenOf(kernel, 'model'))
        .expect(Locator.text('anthropic/opus'))
        .toExist()
        .expect(Locator.text('anthropic/haiku'))
        .toExist()
        .expect(Locator.text('openai/gpt'))
        .toExist()
    }).pipe(Effect.provide(store)),
  )

  it.effect('with nothing recorded it names the first step and draws no bar', () =>
    Effect.gen(function* () {
      const kernel = yield* realKernel
      const s = yield* HtmlScene.make(UsageNoDeps, {})
      s.resolve(usageUrl.reading, usageUrl.defaults)
        .resolve(LoadUsage, yield* screenOf(kernel, 'provider'))
        .expect(Locator.attr('id', 'usage-chart'))
        .toBeAbsent()
        .expect(Locator.text('No model call recorded per provider in this window yet. A model call records it.'))
        .toExist()
        .click(HtmlLocator.role('button', { name: 'Start a thread' }))
        .emitted(UsageEvents.RunCommand({ command: 'thread.new', input: {} }))
    }).pipe(Effect.provide(store)),
  )

  it.effect('while the read is in flight it says it is reading, and claims nothing yet', () =>
    Effect.gen(function* () {
      const kernel = yield* realKernel
      const s = yield* HtmlScene.make(UsageNoDeps, {})
      // The init already ran the read; nothing has resolved it, so the chart is neither empty nor drawn.
      s.expect(Locator.attr('id', 'usage-loading'))
        .toExist()
        .resolve(usageUrl.reading, usageUrl.defaults)
        .expect(Locator.attr('id', 'usage-loading'))
        .toExist()
        .expect(Locator.attr('id', 'usage-chart'))
        .toBeAbsent()
        .expect(Locator.attr('id', 'usage-empty'))
        .toBeAbsent()
        .resolve(LoadUsage, yield* screenOf(kernel, 'provider'))
        .expect(Locator.attr('id', 'usage-loading'))
        .toBeAbsent()
    }).pipe(Effect.provide(store)),
  )

  it.effect('choosing a breakdown writes it to the URL and reads that dimension', () =>
    Effect.gen(function* () {
      const kernel = yield* realKernel
      yield* seed(kernel)
      const s = yield* HtmlScene.make(UsageNoDeps, {})
      // The URL names nothing, so the island opens on the default breakdown and chain its click behind it.
      s.resolve(usageUrl.reading, usageUrl.defaults)
        .expectExact(LoadUsage.make({ by: 'provider', range: '7d' }))
        .resolve(LoadUsage, yield* screenOf(kernel, 'provider'))
        .click(Locator.attr('id', 'usage-by-project'))
        // The click reads the other dimension and writes it to this chart's URL state, as a history entry.
        .expectExact(LoadUsage.make({ by: 'project', range: '7d' }), usageUrl.save({ by: 'project' }, 'push'))
        .resolve(usageUrl.writing, undefined)
        .resolve(LoadUsage, yield* screenOf(kernel, 'project'))
        .expect(Locator.text('/src/maocode'))
        .toExist()
    }).pipe(Effect.provide(store)),
  )

  it.effect('the breakdown and the window a link names are the ones it opens on', () =>
    Effect.gen(function* () {
      const kernel = yield* realKernel
      const s = yield* HtmlScene.make(UsageNoDeps, {})
      s.resolve(usageUrl.reading, { by: 'account', range: 'all' })
        .expect(Locator.attr('id', 'usage-by-account'))
        .toHaveAttribute('aria-pressed', 'true')
        .expect(Locator.attr('id', 'usage-range-all'))
        .toHaveAttribute('aria-pressed', 'true')
        .expectExact(LoadUsage.make({ by: 'account', range: 'all' }))
        .resolve(LoadUsage, yield* screenOf(kernel, 'account'))
    }).pipe(Effect.provide(store)),
  )

  it.effect('story: a finished turn reads the breakdown on screen again', () =>
    Effect.gen(function* () {
      const kernel = yield* realKernel
      const s = yield* Story.make(UsageNoDeps, {})
      // The chart also watches the address bar, so Back and Forward are the same two choices again.
      assert.deepStrictEqual(s.subscriptions, ['usageUrl', 'turns'])
      // The init's own read comes first; a turn finishing while it is in flight is one switched read, not a queue.
      s.resolve(usageUrl.reading, usageUrl.defaults).resolve(LoadUsage, yield* screenOf(kernel, 'provider'))
      s.send(UsageMessage.TurnFinished()).expectExact(LoadUsage.make({ by: 'provider', range: '7d' }))
      // Settled: the turn's read is the last work this story leaves open.
      s.resolve(LoadUsage, yield* screenOf(kernel, 'provider'))
    }).pipe(Effect.provide(store)),
  )
})
