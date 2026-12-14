import { assert, describe, it } from '@effect/vitest'
import type { Page } from '@playwright/test'
import { Effect, FileSystem, Path } from 'effect'
import {
  fill,
  notreCli,
  openSession,
  openThreads,
  platform,
  press,
  seeAttached,
  seeText,
  seeVisible,
  type Viewport,
  writeScreenshotReported,
} from '@notrecode/web-testing'

/**
 * A phone's thread bar names the thread itself: the switcher's tab strip is not drawn there (the bar keeps the drawer, the
 * title and the ⋯, `base.css`, and the title keeps its 160 px floor), so the title is the field's door and a thread tab's
 * Edit title, in the thread ⋯, opens the same field. Enter renames the thread through `page.thread.rename`, the command a
 * wide page's tab field runs; Escape leaves the title as it was.
 *
 * Evidence: `apps/web/artifacts/phone-tab-menu-*.png`, refreshed with `NOTRECODE_SCREENSHOTS=1`.
 */

const phone: Viewport = { name: 'phone', width: 390, height: 844, touch: true }

/** The field the bar's title becomes while it is edited: same id, so the bar's title is read where it was either way. */
const field = '#thread-title[aria-label="Edit title"]'

/** Bounded wait for the field the bar drew to take the caret: the mount focuses it on its insertion, a task after it. */
const focused = (page: Page, selector: string) =>
  Effect.promise(() =>
    page.waitForFunction(
      sel => {
        const node = document.querySelector(sel)
        return node !== null && node === node.ownerDocument.activeElement
      },
      selector,
      { timeout: 5_000 },
    ),
  )

describe('web: a phone edits its thread title in the bar', () => {
  it.layer(platform, { excludeTestServices: true })(it => {
    it.effect(
      'the bar title opens the field, and the thread ⋯’s Edit title opens the same one',
      () =>
        Effect.gen(function* () {
          const fs = yield* FileSystem.FileSystem
          const path = yield* Path.Path
          const { open, pageErrors, home } = yield* openSession('[]')
          const created = yield* notreCli(home, ['threads', 'new', 'Release notes'])
          // A thread with a message is listed (an empty one folds under Empty drafts).
          yield* notreCli(home, ['threads', 'send', created.split('\n')[0]?.trim() ?? '', 'Draft the notes.'])
          const page = yield* open(phone)
          const shot = (name: string) =>
            Effect.gen(function* () {
              if (globalThis.process?.env.NOTRECODE_SCREENSHOTS !== '1') return
              const directory = path.resolve(import.meta.dirname, '..', 'artifacts')
              yield* fs.makeDirectory(directory, { recursive: true })
              const bytes = yield* Effect.promise(() => page.screenshot({ animations: 'disabled', style: '#foldkit-devtools { display: none }' }))
              yield* writeScreenshotReported({ file: path.join(directory, name), bytes })
            })

          yield* openThreads(page, phone)
          yield* Effect.promise(() => page.locator('#threads li[data-thread]', { hasText: 'Release notes' }).first().click())
          // The bar names the thread, and the switcher keeps one control there: More panels, not the strip's tab.
          yield* seeText(page, '#thread-title', 'Release notes')
          assert.isFalse(
            yield* Effect.promise(() => page.locator('[data-wb-switcher] [role="tablist"]').isVisible()),
            'a thread’s bar draws no tab strip on a phone',
          )
          yield* seeVisible(page, '[data-wb-panels-more]')

          // The title is the field's door: pressing it edits in place, its text selected.
          yield* Effect.promise(() => page.locator('#thread-title').click())
          yield* seeAttached(page, field)
          yield* focused(page, field)
          // Its text is selected: typing replaces the old title, as a tab's field did.
          assert.isTrue(
            yield* Effect.promise(() =>
              page.locator(field).evaluate(node => node instanceof HTMLInputElement && node.selectionStart === 0 && node.selectionEnd === node.value.length),
            ),
            'the title field takes the caret with its text selected',
          )
          yield* shot('phone-tab-menu-02-rename.png')
          yield* fill(page, field, 'Release notes for 0.4')
          yield* press(page, field, 'Enter')
          yield* seeText(page, '#thread-title', 'Release notes for 0.4')
          yield* shot('phone-tab-menu-03-renamed.png')

          // The thread ⋯ keeps Edit title: the same field, opened from the keyboard's door, and Escape leaves the title be.
          yield* Effect.promise(() => page.locator('#thread-menu').click())
          yield* seeText(page, '#tab-menu', 'Edit title')
          yield* shot('phone-tab-menu-01-open.png')
          yield* Effect.promise(() => page.locator('#tab-menu [role="menuitem"]', { hasText: 'Edit title' }).click())
          yield* seeAttached(page, field)
          yield* focused(page, field)
          yield* fill(page, field, 'Release notes (draft)')
          yield* press(page, field, 'Escape')
          yield* seeText(page, '#thread-title', 'Release notes for 0.4')
          assert.strictEqual(
            yield* Effect.promise(() => page.locator('[data-thread-panel] #thread-title').getAttribute('aria-label')),
            null,
            'Escape leaves the title, not the field',
          )
          assert.deepStrictEqual(pageErrors, [])
          yield* Effect.promise(() => page.close())
        }).pipe(Effect.scoped),
      // One dev process, one Chromium page and two renames.
      120_000,
    )
  })
})
