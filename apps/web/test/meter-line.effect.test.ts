// @vitest-environment happy-dom
import { HtmlScene } from '@effect/ui/html/testing'
import { Locator } from '@effect/ui/testing'
import { describe, it } from '@effect/vitest'
import { Effect } from 'effect'
import { LoadMeter, MeterLineMessage, MeterLineNoDeps } from '../src/web/views/meter-line-component.ts'

/**
 * DSH's meter line under the composer: the thread's place and its running totals, each from an operation's answer,
 * and nothing drawn for a figure no operation could read.
 */

describe('the meter line under the composer', () => {
  it.effect('names its own workspace and how far it is ahead, then turns, steps, tokens, cache hit and cost', () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(MeterLineNoDeps, { threadId: 't1' })
      s.expect(Locator.attr('data-part', 'meter-line')).toHaveAttribute('aria-busy', 'true')
      s.expectHas(LoadMeter.make({ threadId: 't1' })).resolve(
        LoadMeter,
        MeterLineMessage.Loaded({
          meter: {
            location: { _tag: 'Workspace', name: 'agent-web-ux', base: 'main', ahead: 3 },
            stats: {
              turns: 292,
              steps: 2489,
              tokens: 1_256_000_000,
              cacheHit: 99,
              costMicros: 278_000_000,
              uncachedInputTokens: 0,
              cachedInputTokens: 1_250_000_000,
              cacheWriteTokens: 0,
              outputTokens: 6_000_000,
            },
          },
        }),
      )
      s.expect(Locator.attr('data-part', 'meter-location')).toHaveText('Own workspace agent-web-ux · 3 ahead of main')
      s.expect(Locator.attr('data-part', 'meter-stats')).toHaveText('292 turns · 2.5K steps · 1256M tok · Cache hit 99% · ≈$278')
    }),
  )

  it.effect('draws what `usage.thread` answers: turns it could not count are left out, the rest stay', () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(MeterLineNoDeps, { threadId: 't3' })
      s.expectHas(LoadMeter.make({ threadId: 't3' })).resolve(
        LoadMeter,
        MeterLineMessage.Loaded({
          meter: {
            location: { _tag: 'Unknown' },
            stats: {
              turns: null,
              steps: 1,
              tokens: 120,
              cacheHit: null,
              costMicros: 0,
              uncachedInputTokens: 100,
              cachedInputTokens: 0,
              cacheWriteTokens: 0,
              outputTokens: 20,
            },
          },
        }),
      )
      s.expect(Locator.attr('data-part', 'meter-location')).toBeAbsent()
      s.expect(Locator.attr('data-part', 'meter-stats')).toHaveText('1 step · 120 tok')
    }),
  )

  it.effect('in the project folder, with no usage read: the place alone, never a row of zeros', () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(MeterLineNoDeps, { threadId: 't2' })
      s.expectHas(LoadMeter.make({ threadId: 't2' })).resolve(
        LoadMeter,
        MeterLineMessage.Loaded({ meter: { location: { _tag: 'Project', name: 'maocode' }, stats: null } }),
      )
      s.expect(Locator.attr('data-part', 'meter-location')).toHaveText('In the project · maocode')
      s.expect(Locator.attr('data-part', 'meter-stats')).toBeAbsent()
    }),
  )
})
