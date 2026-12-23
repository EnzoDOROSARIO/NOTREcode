import { assert, describe, it } from '@effect/vitest'
import type { Page } from '@playwright/test'
import { Effect } from 'effect'
import { openSession, platform, seeText, type Viewport, waitStep } from '@notrecode/web-testing'

/**
 * Dogfood 2026-12-05 d-web #8: Tab to a thread row's ⋯, Enter, Escape. The menu closed and the focus fell to `body`,
 * while the filters menu gave it back to its trigger. Escape now closes the row's menu and the focus is on that row's ⋯
 * again, so a keyboard user keeps their place in the list.
 */
const desktop: Viewport = { name: 'desktop', width: 1280, height: 800 }

/** The focused element, as a short description a failure can name. */
const activeElement = (page: Page) =>
  Effect.promise(() =>
    page.evaluate(() => {
      const active = document.activeElement
      return active === null ? 'none' : `${active.tagName.toLowerCase()}${active.id === '' ? '' : `#${active.id}`}`
    }),
  )

/** Waits until the focus is on the row's ⋯ (`id`) again, and names where it is when it never comes back. */
const focusIsBack = Effect.fn('row menu focus wait')(function* (page: Page, id: string) {
  const back = yield* Effect.promise(() =>
    page
      .waitForFunction(expected => document.activeElement?.id === expected, id, { timeout: 5_000 })
      .then(
        () => true,
        () => false,
      ),
  )
  assert.isTrue(back, `the focus is back on the row's ⋯ (#${id}), not ${yield* activeElement(page)}`)
})

describe('a thread row menu and Escape', () => {
  it.layer(platform, { excludeTestServices: true })(it => {
    it.effect(
      "Escape closes the row's ⋯ menu and gives the focus back to that ⋯",
      () =>
        Effect.gen(function* () {
          const { open, pageErrors } = yield* openSession(JSON.stringify([{ text: ['First answer.'] }]))
          const page = yield* open(desktop)
          yield* Effect.promise(() => page.locator('#message-draft').click())
          yield* Effect.promise(() => page.keyboard.type('Ship the login fix'))
          yield* Effect.promise(() => page.getByRole('button', { name: 'Send', exact: true }).click())
          yield* seeText(page, '#messages', 'First answer.')
          yield* seeText(page, '#threads [data-thread]', 'Ship the login fix')
          const row = page.locator('#threads [data-thread]').filter({ hasText: 'Ship the login fix' }).first()
          const trigger = row.locator('[data-row-actions]')
          const id = (yield* Effect.promise(() => trigger.getAttribute('id'))) ?? ''
          const threadId = (yield* Effect.promise(() => row.getAttribute('data-thread'))) ?? ''
          yield* Effect.promise(() => trigger.focus())
          yield* Effect.promise(() => page.keyboard.press('Enter'))
          yield* waitStep({ page, step: 'the row menu opens', locator: page.locator('#thread-row-menu [data-row-menu-item]').first() })
          yield* waitStep({ page, step: 'the row menu listens for its shortcuts', locator: page.locator('[data-menu-keys]'), state: 'attached' })
          // The menu takes the focus on open, so the arrow keys, Enter and Escape work without a pointer.
          yield* Effect.promise(() => page.waitForFunction(() => document.activeElement?.closest('#thread-row-menu') !== null, undefined, { timeout: 5_000 }))
          yield* Effect.promise(() => page.keyboard.press('ArrowDown'))
          yield* waitStep({ page, step: 'ArrowDown highlights a row', locator: page.locator('#thread-row-menu [data-highlighted]') })
          yield* Effect.promise(() => page.keyboard.press('Escape'))
          yield* waitStep({ page, step: 'the row menu closes', locator: page.locator('#thread-row-menu [data-row-menu-item]').first(), state: 'detached' })
          yield* waitStep({ page, step: 'the row menu stops listening', locator: page.locator('[data-menu-keys]'), state: 'detached' })
          yield* focusIsBack(page, id)

          // Enter picks the highlighted row: the first row (Pin thread) pins the thread and closes the menu.
          yield* Effect.promise(() => page.keyboard.press('Enter'))
          yield* waitStep({ page, step: 'the row menu opens again', locator: page.locator('#thread-row-menu [data-row-menu-item]').first() })
          yield* waitStep({ page, step: 'the row menu listens for its shortcuts', locator: page.locator('[data-menu-keys]'), state: 'attached' })
          yield* Effect.promise(() => page.waitForFunction(() => document.activeElement?.closest('#thread-row-menu') !== null, undefined, { timeout: 5_000 }))
          // Home, not ArrowDown: a menu opened again before its closing ended still has its last row highlighted, and ArrowDown
          // would go on from there.
          yield* Effect.promise(() => page.keyboard.press('Home'))
          yield* waitStep({
            page,
            step: 'Home highlights Pin thread',
            locator: page.locator('#thread-row-menu [data-highlighted]', { hasText: 'Pin thread' }),
          })
          yield* Effect.promise(() => page.keyboard.press('Enter'))
          yield* waitStep({
            page,
            step: 'the row menu closes on the pick',
            locator: page.locator('#thread-row-menu [data-row-menu-item]').first(),
            state: 'detached',
          })
          yield* waitStep({ page, step: 'the row menu stops listening', locator: page.locator('[data-menu-keys]'), state: 'detached' })
          yield* Effect.promise(() =>
            page.waitForFunction(
              threadId => document.querySelector(`#threads [data-thread="${threadId}"]`)?.closest('[data-section]')?.getAttribute('data-section') === 'pinned',
              threadId,
              { timeout: 5_000 },
            ),
          )
          yield* focusIsBack(page, id)

          // The shortcut key the menu shows (P Unpin thread) runs its row while the menu is open and returns the focus.
          yield* Effect.promise(() => page.keyboard.press('Enter'))
          yield* waitStep({ page, step: 'the row menu opens for the shortcut', locator: page.locator('#thread-row-menu [data-row-menu-item]').first() })
          yield* waitStep({ page, step: 'the row menu listens for its shortcuts', locator: page.locator('[data-menu-keys]'), state: 'attached' })
          yield* Effect.promise(() => page.waitForFunction(() => document.activeElement?.closest('#thread-row-menu') !== null, undefined, { timeout: 5_000 }))
          yield* Effect.promise(() => page.keyboard.press('p'))
          yield* waitStep({
            page,
            step: 'the row menu closes on the shortcut',
            locator: page.locator('#thread-row-menu [data-row-menu-item]').first(),
            state: 'detached',
          })
          yield* Effect.promise(() =>
            page.waitForFunction(
              threadId => document.querySelector(`#threads [data-thread="${threadId}"]`)?.closest('[data-section]')?.getAttribute('data-section') !== 'pinned',
              threadId,
              { timeout: 5_000 },
            ),
          )
          yield* focusIsBack(page, id)
          assert.deepStrictEqual(pageErrors, [])
        }).pipe(Effect.scoped),
      // One dev process, one Chromium page and one scripted turn.
      90_000,
    )
  })
})
