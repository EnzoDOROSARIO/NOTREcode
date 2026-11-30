import { assert, describe, it } from '@effect/vitest'
import { Effect } from 'effect'
import { click, openSession, platform, seeAttached, seeVisible, webmcpBrowser, type Viewport } from './dev-session.ts'
import { pairedTools } from './paired-page.ts'

/**
 * QA 2026-11-30 row 7: at 390 px the paired strip took 119 px (14 % of the screen), printed the whole pairing id and
 * offered one control that ended the pairing, so a driver that needed a single call kept a header block on screen.
 *
 * The strip is now one row: the state in five words, a control that copies the id, and Hide. Hiding leaves the tab
 * paired and folds the strip into a chip; revoking moved behind that chip, one press further from a mis-tap.
 */
const phone: Viewport = { name: 'phone', width: 390, height: 844, touch: true }

describe('webmcp: the paired strip is one line on a phone', () => {
  it.layer(platform, { excludeTestServices: true })(it => {
    it.effect(
      'draws one compact row that copies the id and hides to a chip without ending the pairing',
      () =>
        Effect.gen(function* () {
          const { paths, open, pageErrors } = yield* openSession(JSON.stringify([{ text: ['Noted.'] }]), { browserArgs: webmcpBrowser })
          const page = yield* open(phone)
          const { call, pairing } = yield* pairedTools(page, phone)
          const strip = page.locator('[data-webmcp-pairing]')
          const stripHeight = (yield* Effect.promise(() => strip.boundingBox()))?.height ?? 0
          assert.isAtMost(stripHeight, 56, `the paired strip is one row at 390 px, not a header block (${stripHeight}px)`)
          yield* paths.shoot(page, 'webmcp-strip-phone-01-paired.png')

          // The id is what a driver passes to `mao page`: the row keeps it in the page and copies it from one control.
          yield* seeAttached(page, '#webmcp-pairing-id')
          const shown = yield* Effect.promise(() => page.locator('#webmcp-pairing-id').innerText())
          assert.strictEqual(shown, pairing, 'the row keeps the id the driver holds')
          yield* click(page, 'button', 'Copy pairing id')
          yield* seeVisible(page, '[data-webmcp-copied="true"]')

          // Hide folds the strip into a chip and leaves the pairing alone: the driver's next call still runs.
          yield* click(page, 'button', 'Hide')
          yield* seeVisible(page, '[data-webmcp-chip]')
          assert.isFalse((yield* call('page.state')).isError, 'hiding the strip does not end the pairing')
          yield* paths.shoot(page, 'webmcp-strip-phone-02-hidden.png')

          // Revoking is behind the chip: one press opens it, the next ends the pairing.
          yield* click(page, 'button', 'WebMCP paired')
          yield* seeVisible(page, '[data-webmcp-chip-menu]')
          yield* click(page, 'button', 'Revoke WebMCP')
          yield* Effect.promise(() => page.locator('#webmcp-pairing-id').waitFor({ state: 'detached' }))
          assert.isTrue((yield* call('page.state')).isError, 'revoking from the chip ends the pairing')
          yield* Effect.promise(() => page.close())
          assert.deepStrictEqual(pageErrors, [], 'no page errors')
        }),
      // Justified: one dev process and one Chromium, opened once; the block drives the strip and one tool call.
      120_000,
    )
  })
})
