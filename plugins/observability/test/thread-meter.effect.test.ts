// @vitest-environment happy-dom
import { HtmlScene } from '@effect/ui/html/testing'
import { Locator } from '@effect/ui/testing'
import { assert, describe, it } from '@effect/vitest'
import { Popover, PopoverEvents } from '@effect/ui-kit'
import { Effect } from 'effect'
import { LoadTiming, LoadUsage, MeterReadings, ThreadMeterMessage, ThreadMeterNoDeps } from '../src/ui/thread-meter.ts'

/**
 * dshfiles' composer statistics on the meter line (owner round 38, img5-7): turns and steps open Thread statistics,
 * tokens open Token usage, each figure an operation's answer and a figure nothing measured left out.
 */

const usage = {
  turns: 298,
  steps: 5327,
  tokens: 3_005_068_751,
  cacheHit: 97,
  costMicros: 1_177_430_000,
  uncachedInputTokens: 10_902,
  cachedInputTokens: 2_897_202_208,
  cacheWriteTokens: 103_976_176,
  outputTokens: 3_879_465,
}

const loaded = (overrides: Partial<typeof usage> = {}) =>
  ThreadMeterMessage.Loaded({ thread: 't1', anchor: 'composer-card', usage: { ...usage, ...overrides } })

describe('the thread meter on the composer’s meter line', () => {
  it.effect('reads turns and steps, then tokens, cache hit and cost, as dshfiles’ two pills', () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(ThreadMeterNoDeps, {})
      s.expectHas(LoadUsage.make()).resolve(LoadUsage, loaded())
      s.expect(Locator.attr('data-meter', 'stats')).toHaveText('298 turns · 5327 steps')
      s.expect(Locator.attr('data-meter', 'tokens')).toHaveText('3005M tok · Cache hit 97% · ≈$1,177')
    }),
  )

  it.effect('opens Thread statistics, reads the timing then, and drops what nothing measured', () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(ThreadMeterNoDeps, {})
      s.expectHas(LoadUsage.make()).resolve(LoadUsage, loaded())
      s.childEmit(Popover, 'meter-stats', PopoverEvents.RequestedOpen({ triggerId: 'meter-stats-t1', reason: 'trigger-press' }))
      s.expect(Locator.attr('data-meter', 'stats')).toHaveAttribute('aria-expanded', 'true')
      s.expectHas(LoadTiming.make()).resolve(
        LoadTiming,
        ThreadMeterMessage.TimingLoaded({ timing: { llmMs: 39_660_000, toolMs: null, ttftMs: 3_600, tokensPerSecond: 191.4 } }),
      )
      s.expect(Locator.attr('data-meter-rows', 'stats')).toHaveText('LLM time11h 01mAvg time to first token (TTFT)3.6sTokens per second (TPS)191 tok/s')
    }),
  )

  it.effect('lists the token buckets under the exact total, and leaves out a cache that was never written', () =>
    Effect.gen(function* () {
      assert.deepStrictEqual(MeterReadings.usage(usage), [
        ['Cache hit', '97%'],
        ['Uncached input', '10,902 tok'],
        ['Cached input', '2,897,202,208 tok'],
        ['Cache write', '103,976,176 tok'],
        ['Output', '3,879,465 tok'],
        ['Cost', '≈$1,177.43'],
      ])
      const s = yield* HtmlScene.make(ThreadMeterNoDeps, {})
      s.expectHas(LoadUsage.make()).resolve(LoadUsage, loaded({ cacheWriteTokens: 0, cacheHit: 0, costMicros: 0 }))
      // A zero cache hit and no cost leave the pill; the popover still lists the cache hit.
      s.expect(Locator.attr('data-meter', 'tokens')).toHaveText('3005M tok')
      s.childEmit(Popover, 'meter-tokens', PopoverEvents.RequestedOpen({ triggerId: 'meter-tokens-t1', reason: 'trigger-press' }))
      s.expect(Locator.attr('data-meter-rows', 'tokens')).toHaveText('Cache hit0%Uncached input10,902 tokCached input2,897,202,208 tokOutput3,879,465 tok')
    }),
  )

  it.effect('draws no pill before a step ran, or when the totals could not be read', () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(ThreadMeterNoDeps, {})
      s.expectHas(LoadUsage.make()).resolve(LoadUsage, ThreadMeterMessage.Loaded({ thread: 't1', anchor: '', usage: null }))
      s.expect(Locator.attr('data-meter', 'stats')).toBeAbsent()
      const fresh = yield* HtmlScene.make(ThreadMeterNoDeps, {})
      fresh
        .expectHas(LoadUsage.make())
        .resolve(LoadUsage, loaded({ turns: 0, steps: 0, tokens: 0, uncachedInputTokens: 0, cachedInputTokens: 0, cacheWriteTokens: 0, outputTokens: 0 }))
      fresh.expect(Locator.attr('data-meter', 'stats')).toBeAbsent()
    }),
  )
})
