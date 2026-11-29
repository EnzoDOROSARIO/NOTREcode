import { assert, describe, it } from '@effect/vitest'
import type { Page } from '@playwright/test'
import { Effect } from 'effect'
import { openSession, openThreads, platform, seeAttached, seeText, seeVisible, type Viewport } from './dev-session.ts'

/**
 * The sidebar's thread list as an Effect UI island (`plans/30-effect-ui.md`, phase 3): its rows, its search, the
 * current-thread mark, and the phone drawer's titles, which the shell now reads itself. Evidence lands as
 * `artifacts/thread-list-island-<scheme>-<viewport>.png` with `MAOCODE_SCREENSHOTS=1`.
 */
const title = 'Island thread'

const desktop: Viewport = { name: 'desktop', width: 1280, height: 800, colorScheme: 'light' }
const phone: Viewport = { name: 'phone', width: 390, height: 844, colorScheme: 'light', touch: true }

const ready = (page: Page) => Effect.promise(() => page.locator('#thread-view [data-wb-root]:not([data-wb-loading])').waitFor({ timeout: 0 }))

/** The island's own controls: the component draws them, not the Foldkit body. */
const seeIsland = (page: Page) =>
  Effect.gen(function* () {
    yield* seeVisible(page, '#threads')
    yield* seeVisible(page, '#thread-search')
    yield* seeVisible(page, '#new-thread')
  })

const schemes = ['light', 'dark'] as const

describe('the thread list island', () => {
  it.layer(platform, { excludeTestServices: true })(it => {
    it.effect(
      'draws its rows at 1280 and 390 px in both schemes, and the drawer from the shell own titles',
      () =>
        Effect.gen(function* () {
          const { paths, open, pageErrors } = yield* openSession(JSON.stringify([{ text: ['Done.'] }]))
          const page = yield* open(desktop)
          yield* ready(page)
          yield* Effect.promise(() => page.locator('#message-draft').fill(title))
          yield* Effect.promise(() => page.locator('#message-draft').press('Enter'))
          yield* seeText(page, '#messages', 'Done.')

          for (const scheme of schemes) {
            yield* Effect.promise(() => page.emulateMedia({ colorScheme: scheme }))
            yield* seeIsland(page)
            // The row of the thread the shell shows reads as current: the shell publishes it, the island draws it.
            yield* seeText(page, '#threads [data-thread]', title)
            yield* seeAttached(page, '#threads [data-thread][data-active="true"]')
            yield* paths.shoot(page, `thread-list-island-${scheme}-desktop.png`)
            // The phone shows one panel at a time: the switcher's Threads tab is the same island at 390 px.
            yield* Effect.promise(() => page.setViewportSize({ width: phone.width, height: phone.height }))
            yield* Effect.promise(() => page.locator('[data-wb-root][data-phone]').waitFor({ timeout: 0 }))
            yield* openThreads(page, phone)
            yield* seeIsland(page)
            yield* paths.shoot(page, `thread-list-island-${scheme}-phone.png`)
            yield* Effect.promise(() => page.setViewportSize({ width: desktop.width, height: desktop.height }))
            yield* Effect.promise(() => page.locator('[data-wb-root][data-phone]').waitFor({ state: 'detached', timeout: 0 }))
          }

          // The titles the shell keeps for itself: a phone's drawer lists the thread from the shell's own
          // `threads.list` read, because that page used to live in the list's Foldkit Model.
          yield* Effect.promise(() => page.setViewportSize({ width: phone.width, height: phone.height }))
          yield* Effect.promise(() => page.locator('[data-wb-root][data-phone]').waitFor({ timeout: 0 }))
          yield* Effect.promise(() => page.locator('#open-sidebar').first().click())
          yield* Effect.promise(() => page.locator('[data-sidebar="open"]').waitFor({ timeout: 0 }))
          yield* Effect.promise(() => page.locator('[data-drawer-row]', { hasText: title }).first().waitFor({ state: 'visible', timeout: 0 }))
          // One row for the one thread: the shell read its title itself, since that page left the list's Foldkit Model.
          assert.strictEqual(yield* Effect.promise(() => page.locator('[data-drawer-row]', { hasText: title }).count()), 1, 'the drawer lists the one thread')
          yield* paths.shoot(page, 'thread-list-island-phone-drawer.png')

          yield* Effect.promise(() => page.close())
          assert.deepStrictEqual(pageErrors, [], 'no page errors')
        }).pipe(Effect.scoped),
      // Justified: one dev process and Chromium, one page resized across four viewports and a turn.
      180_000,
    )
  })
})

const titles = ['Batch alpha', 'Batch beta', 'Batch gamma'] as const

const rowOf = (page: Page, text: string) => page.locator('#threads [data-thread]').filter({ hasText: text }).first()

/** One thread per title, from the sidebar's own New thread button: three rows to pick from. */
const threeThreads = (page: Page) =>
  Effect.gen(function* () {
    for (const [index, title] of titles.entries()) {
      yield* Effect.promise(() => page.locator('#new-thread').click())
      yield* Effect.promise(() => page.locator('#message-draft').fill(title))
      yield* Effect.promise(() => page.locator('#message-draft').press('Enter'))
      yield* seeText(page, '#messages', ['First answer.', 'Second answer.', 'Third answer.'][index] ?? '')
      yield* seeText(page, '#threads [data-thread]', title)
    }
  })

/** A checkbox toggled from the keyboard, as a person without a pointer does: focus, then Space. */
const pickByKeyboard = (page: Page, title: string) =>
  Effect.promise(async () => {
    const box = page.getByRole('checkbox', { name: `Select ${title}`, exact: true })
    await box.focus()
    await box.press('Space')
  })

/**
 * Inspiration 13: Paseo's batch affordance with no new domain operation. Two of three visible rows are archived
 * explicitly, the notice reports the pair, and Undo restores exactly those two: the third row, the transcript behind
 * each archived row and the rest of the page are untouched, because `threads.archive` is a flag, not a delete.
 */
describe('archiving a selection of threads', () => {
  const desktop: Viewport = { name: 'desktop', width: 1280, height: 800, colorScheme: 'light' }

  it.layer(platform, { excludeTestServices: true })(it => {
    it.effect(
      'archives two of three picked rows from the keyboard, undoes only those, and leaves the third alone',
      () =>
        Effect.gen(function* () {
          const { paths, open, pageErrors } = yield* openSession(
            JSON.stringify([{ text: ['First answer.'] }, { text: ['Second answer.'] }, { text: ['Third answer.'] }]),
          )
          const page = yield* open(desktop)
          yield* ready(page)
          yield* threeThreads(page)
          yield* paths.shoot(page, 'thread-archive-selected-desktop-01-three-rows.png')

          // The selection mode is offered where rows can be archived, and each drawn row gets its own named checkbox.
          yield* Effect.promise(() => page.locator('#thread-select').click())
          for (const title of titles) yield* seeVisible(page, `#threads [aria-label="Select ${title}"]`)

          // Two rows, from the keyboard: the third is never in the batch.
          yield* pickByKeyboard(page, 'Batch alpha')
          yield* pickByKeyboard(page, 'Batch beta')
          yield* seeText(page, '#selection-count', '2 selected')
          yield* Effect.promise(() => page.locator('#archive-selected').click())

          // Both rows leave the list on their own confirmation, and the shell closes exactly their two tabs.
          yield* Effect.promise(() => rowOf(page, 'Batch alpha').waitFor({ state: 'detached', timeout: 0 }))
          yield* Effect.promise(() => rowOf(page, 'Batch beta').waitFor({ state: 'detached', timeout: 0 }))
          yield* seeText(page, '#threads [data-thread]', 'Batch gamma')
          yield* seeText(page, '#batch-message', 'Archived 2 threads.')
          yield* seeAttached(page, '#batch-undo')
          assert.strictEqual(yield* Effect.promise(() => page.locator('#threads [data-thread]').count()), 1, 'the third row is the only one left')
          const openTabs = yield* Effect.promise(() => page.locator('[data-wb-tab]').allInnerTexts())
          // One `Archived` per affected row reaches the shell, so the two tabs close and the third stays open.
          assert.deepStrictEqual(
            openTabs.filter(title => titles.some(known => known === title.trim())),
            ['Batch gamma'],
            `only the third thread keeps a tab: ${openTabs.join(' | ')}`,
          )
          yield* paths.shoot(page, 'thread-archive-selected-desktop-02-archived.png')

          // Undo restores the two the batch archived, and nothing else.
          yield* Effect.promise(() => page.locator('#batch-undo').click())
          yield* seeText(page, '#threads [data-thread]', 'Batch alpha')
          yield* seeText(page, '#threads [data-thread]', 'Batch beta')
          yield* Effect.promise(() => page.locator('#batch-notice').waitFor({ state: 'detached', timeout: 0 }))
          assert.strictEqual(yield* Effect.promise(() => page.locator('#threads [data-thread]').count()), 3, 'all three rows are back')
          yield* paths.shoot(page, 'thread-archive-selected-desktop-03-undone.png')

          // The round trip is a flag, not a delete: the transcript behind the row is still there.
          yield* Effect.promise(() =>
            rowOf(page, 'Batch alpha')
              .getByRole('button', { name: /Batch alpha/u })
              .first()
              .click(),
          )
          yield* seeText(page, '#messages', 'First answer.')
          yield* seeText(page, '#threads [data-thread]', 'Batch gamma')

          // A phone reaches the same controls: the mode toggle and a 44 px row, one tap each.
          const phone: Viewport = { name: 'phone', width: 390, height: 844, touch: true }
          const mobile = yield* open(phone)
          yield* openThreads(mobile, phone)
          yield* seeVisible(mobile, '#thread-select')
          yield* Effect.promise(() => mobile.locator('#thread-select').click())
          const box = mobile.getByRole('checkbox', { name: 'Select Batch gamma', exact: true })
          yield* Effect.promise(() => box.waitFor({ state: 'visible', timeout: 0 }))
          const height = yield* Effect.promise(() => box.evaluate(node => node.getBoundingClientRect().height))
          assert.isAtLeast(height, 22, 'the checkbox is a touch target, not a strand')
          yield* Effect.promise(() => box.click())
          yield* seeText(mobile, '#selection-count', '1 selected')
          yield* paths.shoot(mobile, 'thread-archive-selected-phone-01-selection.png')

          yield* Effect.promise(() => mobile.close())
          yield* Effect.promise(() => page.close())
          assert.deepStrictEqual(pageErrors, [], 'no page errors')
        }),
      // Justified: one dev process, Chromium, three scripted turns and two viewports.
      180_000,
    )
  })
})
