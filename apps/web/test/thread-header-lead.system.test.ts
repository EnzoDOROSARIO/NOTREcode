import { assert, describe, it } from '@effect/vitest'
import type { Page } from '@playwright/test'
import { Effect } from 'effect'
import { openSession, platform, type Viewport, waitStep } from './dev-session.ts'

/**
 * Dogfood 2026-12-05 d-phone #7: a plugin's lead chip in the phone's thread header (`thread.header.lead`: the plan's
 * progress, the ports; there a failed "Ports unavailable") took the title's row, and the title was gone. On a phone the
 * title keeps the row beside the drawer button, and the lead chips start the controls' row under it.
 *
 * The chip is the processes plugin's failed Ports chip as it draws (a header chip button): a live supervisor of another
 * version is what fails it, which no scratch home can stage, so the test adds that button to the lead group.
 */
const phone: Viewport = { name: 'phone', width: 390, height: 844, touch: true }

const box = (page: Page, selector: string) =>
  Effect.promise(async () => {
    const found = await page.locator(selector).first().boundingBox()
    assert.isNotNull(found, `${selector} is drawn`)
    return found ?? { x: 0, y: 0, width: 0, height: 0 }
  })

/** The processes plugin's failed Ports chip, as it draws in the lead group. */
const addFailedPortsChip = (page: Page) =>
  Effect.promise(() =>
    page.evaluate(() => {
      const lead = document.querySelector('[data-part="header-lead"]')
      const chip = document.createElement('button')
      chip.type = 'button'
      chip.dataset['ports'] = 'failed'
      chip.textContent = 'Ports unavailable'
      chip.style.cssText = 'min-height:44px;padding:0 8px;white-space:nowrap'
      lead?.append(chip)
    }),
  )

describe('the phone thread header with a lead chip', () => {
  it.layer(platform, { excludeTestServices: true })(it => {
    it.effect(
      'keeps the title on the first row and puts the lead chips on the controls row',
      () =>
        Effect.gen(function* () {
          const { paths, open, pageErrors } = yield* openSession(JSON.stringify([{ text: ['Done.'] }]))
          const page = yield* open(phone)
          yield* Effect.promise(async () => {
            await page.locator('#message-draft').click()
            await page.keyboard.type('A thread whose title should stay readable')
            await page.getByRole('button', { name: 'Send', exact: true }).click()
          })
          yield* waitStep({ page, step: 'the reply drawn', locator: page.getByText('Done.').first() })
          yield* addFailedPortsChip(page)
          const title = yield* box(page, '[id$="thread-title"]')
          const chip = yield* box(page, '[data-ports="failed"]')
          yield* paths.shoot(page, 'thread-header-lead/phone.png')
          assert.isAtLeast(Math.round(title.width), 150, `the title reads (${Math.round(title.width)} px)`)
          assert.isAtLeast(Math.round(chip.y), Math.round(title.y + title.height), 'the lead chip sits under the title, on the controls row')
          // A wide header keeps its single row: the tab names the thread, the lead chips start the bar.
          yield* Effect.promise(() => page.setViewportSize({ width: 1280, height: 800 }))
          yield* Effect.promise(() => page.locator('[data-wb-root]:not([data-phone])').first().waitFor())
          yield* addFailedPortsChip(page)
          yield* paths.shoot(page, 'thread-header-lead/desktop.png')
          assert.deepStrictEqual(pageErrors, [])
        }).pipe(Effect.scoped),
      // One dev process, one Chromium page and one turn.
      90_000,
    )
  })
})
