import { assert, describe, it } from '@effect/vitest'
import { Effect, Exit } from 'effect'
import { desktop, DevSession, openSettings, phone, SessionLayer } from '@notrecode/web-testing'
import { areTouchTargets, boxOf, everyClaim, isSquareTarget } from './fixtures/boxes.ts'

/**
 * What only a real browser draws of Settings, whose content `config` checks in the test process: every section and its
 * panel whole inside the dialog, and 44 px rows and Back on a phone. Apart from `control-boxes`, so two workers share them.
 */

type Box = Effect.Success<ReturnType<typeof boxOf>>

/** A control is drawn whole when its box stays inside the box that holds it: none clipped by a scroll container. */
const isInside = (inner: Box, outer: Box, label: string) => {
  assert.isAtLeast(inner.x, outer.x - 1, `${label} starts inside the dialog, from the left`)
  assert.isAtMost(inner.x + inner.width, outer.x + outer.width + 1, `${label} ends inside the dialog, on the right`)
  assert.isAtLeast(inner.y, outer.y - 1, `${label} starts inside the dialog, from the top`)
  assert.isAtMost(inner.y + inner.height, outer.y + outer.height + 1, `${label} ends inside the dialog, at the bottom`)
}

describe('web: the boxes of Settings', () => {
  it.layer(SessionLayer({ script: '[]' }), { excludeTestServices: true, timeout: '90 seconds' })(it => {
    // The section list replaced a tab strip that hid 2 of 11 sections at 1280 px and 7 of 11 on a phone.
    it.effect.each([
      { name: 'every Settings section and its panel is whole inside the dialog', viewport: desktop },
      { name: 'on a phone every Settings section is whole inside the sheet, with 44 px rows and Back', viewport: phone },
    ])(
      '$name',
      ({ viewport }) =>
        Effect.gen(function* () {
          const { open } = yield* DevSession
          const page = yield* open(viewport)
          const onPhone = viewport.touch === true
          yield* openSettings(page, viewport)
          const tabs = page.locator('[aria-label="Settings sections"] [role="tab"]')
          // The plugins' own sections arrive with the page's plugin UI.
          yield* Effect.promise(() => tabs.nth(8).waitFor({ timeout: 20_000 }))
          const sections = yield* Effect.promise(() =>
            tabs.evaluateAll(nodes =>
              nodes.map(node => ({ id: node.getAttribute('data-settings-section') ?? '', opensPage: node.querySelector('[data-settings-opens]') !== null })),
            ),
          )
          // Every section a view draws, and the first of the plugins' settings forms: the rest draw that same form.
          const firstForm = sections.findIndex(section => section.id.startsWith('config:'))
          const sheet = page.locator('[role="dialog"] [data-settings-expanded]')
          const frame = onPhone ? sheet : sheet.locator('..')
          // The dialog follows the shown section (a short body shrinks it), so it is measured beside each one.
          const inFrame = (selector: string, label: string) =>
            Effect.gen(function* () {
              const box = yield* boxOf(page, selector)
              const outer = yield* Effect.promise(() => frame.boundingBox())
              assert.isNotNull(outer, 'the dialog is drawn')
              isInside(box, outer, label)
            })
          const claims: Record<string, Exit.Exit<unknown>> = {}
          for (const [index, section] of sections.entries()) {
            if (section.id.startsWith('config:') && index !== firstForm) continue
            const row = `[aria-label="Settings sections"] [data-settings-section="${section.id}"]`
            yield* Effect.promise(() => page.locator(row).scrollIntoViewIfNeeded())
            claims[`${section.id} row`] = yield* Effect.exit(inFrame(row, `the ${section.id} row`))
            if (onPhone) claims[`${section.id} row, 44 px`] = yield* Effect.exit(areTouchTargets(page, row))
            if (section.opensPage) continue
            yield* Effect.promise(() => page.locator(row).click())
            claims[`${section.id} panel`] = yield* Effect.exit(
              inFrame(`#settings-section-panel[data-settings-section-panel="${section.id}"]`, `the ${section.id} panel`),
            )
            if (!onPhone) continue
            claims[`${section.id} Back`] = yield* Effect.exit(isSquareTarget(page, '#settings-section-back'))
            yield* Effect.promise(() => page.locator('#settings-section-back').click())
          }
          yield* everyClaim(claims)
          yield* Effect.promise(() => page.close())
        }),
      // Every section of Settings opened at two sizes.
      60_000,
    )

    it.effect('no case left an error on a page', () =>
      Effect.gen(function* () {
        const { pageErrors } = yield* DevSession
        assert.deepStrictEqual(pageErrors, [])
      }),
    )
  })
})
