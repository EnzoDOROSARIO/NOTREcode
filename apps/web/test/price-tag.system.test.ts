import { assert, describe, it } from '@effect/vitest'
import type { Page } from '@playwright/test'
import { Effect, Schema } from 'effect'
import { fill, openSession, platform, press, seeAttached, seeText, type Viewport, webmcpBrowser } from './dev-session.ts'
import { pageCaller, pairedTools } from './paired-page.ts'

/**
 * The price tag on the real app (`plugins/price-tag`, off by default, on here through `MAOCODE_WEB_ENABLE`), with the
 * scripted model on a scratch home: the composer chip quotes the next turn as `$?` while the model has no price, a
 * price once `models.prices` names one, and the warning colour once a thread budget would pass its 80 % mark — then the
 * first Send holds with the reason and the second one sends. `MAOCODE_SCREENSHOTS=1` writes
 * `artifacts/poc-2026-12-05/price-tag/*-{desktop,phone}.png`.
 */
const variants: ReadonlyArray<Viewport> = [
  { name: 'desktop', width: 1280, height: 800 },
  { name: 'phone', width: 390, height: 844, touch: true },
]

/** The control row's chip on a wide screen; a phone's row is full, so there it is the meter line's. */
const chipOf = (viewport: Viewport) => (viewport.touch === true ? '[data-price-tag="meter"]' : '[data-price-tag=""]')
const scriptedPrice = { 'scripted/default': { inputPerMillion: 3_000_000, outputPerMillion: 15_000_000, cachedInputPerMillion: 300_000 } }
const CreatedThread = Schema.Struct({ id: Schema.String })
const Shown = Schema.Struct({ thread: Schema.Struct({ panel: Schema.String }) })
const QuoteHigh = Schema.Struct({ costMicros: Schema.NullOr(Schema.Struct({ high: Schema.Number })) })

/** The chip's whole line, as its label names it. */
const chipText = (page: Page, chip: string) => Effect.promise(async () => (await page.locator(chip).getAttribute('aria-label')) ?? '')

/** Waits until the chip reads something other than `before`: a quote read again once the draft grew a step. */
const chipMoves = (page: Page, chip: string, before: string) =>
  Effect.promise(() =>
    page.waitForFunction(([selector, text]) => document.querySelector(selector ?? '')?.getAttribute('aria-label') !== text, [chip, before], {
      timeout: 10_000,
    }),
  )

const openThread = (page: Page, viewport: Viewport, threadId: string) =>
  Effect.gen(function* () {
    const tools = yield* pairedTools(page, viewport)
    const shown = Schema.decodeUnknownSync(Shown)((yield* tools.call('page.thread.open', { threadId })).structuredContent)
    yield* tools.call('page.layout.activate', { panel: shown.thread.panel })
    yield* seeAttached(page, chipOf(viewport))
  })

describe('web: the price tag', () => {
  it.layer(platform, { excludeTestServices: true })(it => {
    it.effect(
      'quotes the next turn, reads $? without a price, warns past a budget mark and makes Send ask once',
      () =>
        Effect.gen(function* () {
          const { paths, open, pageErrors } = yield* openSession(JSON.stringify(Array.from({ length: 6 }, () => ({ text: ['Noted.'] }))), {
            browserArgs: webmcpBrowser,
            env: { MAOCODE_WEB_ENABLE: 'price-tag' },
          })
          const shot = (page: Page, viewport: Viewport, name: string) => paths.shoot(page, `poc-2026-12-05/price-tag/${name}-${viewport.name}.png`)
          let priced = false
          for (const viewport of variants) {
            const page = yield* open(viewport)
            const chip = chipOf(viewport)
            const call = yield* pageCaller(page)
            const created = Schema.decodeUnknownSync(CreatedThread)((yield* call('threads.create', { title: `Price tag ${viewport.name}` })).body)
            yield* openThread(page, viewport, created.id)

            // golden rule 19: the scripted model has no price, so the chip says it does not know instead of $0.
            if (!priced) {
              yield* seeText(page, chip, '$?')
              assert.match(yield* chipText(page, chip), /tok · \$\?$/u)
              yield* shot(page, viewport, '01-unknown-price')
              const set = yield* call('config.set', { key: 'models.prices', value: scriptedPrice })
              assert.isTrue(set.ok, `models.prices was written: ${JSON.stringify(set.body)}`)
              priced = true
              // The write swapped the plugin generation, which ends the tab's pairing: a fresh page pairs again.
              yield* Effect.promise(() => page.reload())
              yield* seeAttached(page, '#connection[data-status="connected"]')
              yield* openThread(page, viewport, created.id)
            }

            // One turn of history, then a long draft: the chip reads again once the draft grows past a 1,000-character step, now priced.
            yield* fill(page, '#message-draft', 'First question')
            yield* press(page, '#message-draft', 'Enter')
            yield* seeText(page, '#messages', 'Noted.')
            yield* seeAttached(page, `${chip}[data-cost-known="true"]`)
            const quiet = yield* chipText(page, chip)
            yield* fill(page, '#message-draft', 'Explain the whole plan again, step by step. '.repeat(400))
            yield* chipMoves(page, chip, quiet)
            assert.match(yield* chipText(page, chip), /tok · .*\$\d/u)
            yield* shot(page, viewport, '02-priced')
            // The chip never pushes Send out of a 390 px row: a phone draws it on the meter line instead.
            const send = yield* Effect.promise(() => page.locator('#send').boundingBox())
            assert.isAtMost((send?.x ?? Infinity) + (send?.width ?? 0), viewport.width, 'Send stays on screen')

            // A thread budget the next turn would take past 80 %: the chip turns to the warning colour.
            const quote = Schema.decodeUnknownSync(QuoteHigh)((yield* call('usage.quote', { thread: created.id, draftChars: 17_600 })).body)
            const high = quote.costMicros?.high ?? 0
            assert.isAbove(high, 0)
            const budget = yield* call('config.set', {
              key: 'budgets.budgets',
              value: [
                { id: `poc-${viewport.name}`, scope: 'thread', subject: created.id, metric: 'costMicros', window: 'total', limit: Math.ceil(high * 1.1) },
              ],
            })
            assert.isTrue(budget.ok, `the budget was set: ${JSON.stringify(budget.body)}`)
            yield* fill(page, '#message-draft', 'Explain the whole plan again, step by step, with every detail. '.repeat(300))
            yield* seeAttached(page, `${chip}[data-warn="true"]`)
            yield* shot(page, viewport, '03-warning')

            // Send asks once: the first press holds the draft and names the reason, the second one sends.
            yield* press(page, '#message-draft', 'Enter')
            yield* seeText(page, '[id^="thread-error"]', 'Send again to start it.')
            yield* shot(page, viewport, '04-asked')
            yield* press(page, '#message-draft', 'Enter')
            yield* seeText(page, '#messages', 'with every detail')
            yield* Effect.promise(() => page.close())
          }
          assert.deepStrictEqual(pageErrors, [], 'no page errors')
        }).pipe(Effect.scoped),
      // Justified: one dev server boot and Chromium, a plugin generation swap, then two viewports that each run a turn.
      120_000,
    )
  })
})
