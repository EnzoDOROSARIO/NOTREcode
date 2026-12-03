import { assert, describe, it } from '@effect/vitest'
import { Effect } from 'effect'
import { click, fill, openSession, platform, press, pressKey, seeText, seeVisible, type Viewport } from './dev-session.ts'

/**
 * The notification center (owner round 11; Linear's and Notion's inbox popovers): the rail foot's bell keeps its unread
 * pill and opens the inbox in place, grouped by day, with Mark all read and "Open in a tab" for the full panel; Escape
 * and an outside press close it. The phone's menu row opens the same inbox as a bottom sheet.
 */
const desktop: Viewport = { name: 'desktop', width: 1280, height: 800, colorScheme: 'light' }
const phone: Viewport = { name: 'phone', width: 390, height: 844, colorScheme: 'light', touch: true }

describe('web: the notification center', () => {
  it.layer(platform, { excludeTestServices: true })(it => {
    it.effect(
      'the bell opens the inbox as a popover grouped by day, Escape closes it, Open in a tab opens the panel; a phone gets a sheet',
      () =>
        Effect.gen(function* () {
          const { open, paths, pageErrors } = yield* openSession(JSON.stringify([{ text: ['First answer.'] }, { text: ['Second answer.'] }]))
          const page = yield* open(desktop)
          for (const [question, answer] of [
            ['Draft the release notes', 'First answer.'],
            ['Check the login page', 'Second answer.'],
          ] as const) {
            yield* Effect.promise(() => page.locator('#sidebar-new-thread').click())
            yield* fill(page, '#message-draft', question)
            yield* press(page, '#message-draft', 'Enter')
            yield* seeText(page, '#messages', answer)
          }
          yield* seeVisible(page, '[data-rail-foot] [data-badge="open-notifications"]', 30_000)
          yield* Effect.promise(() => page.locator('[data-rail-foot] #open-notifications').click())
          yield* Effect.promise(() => page.locator('[data-inbox-popover] [data-inbox-row]').first().waitFor({ state: 'visible', timeout: 15_000 }))
          yield* seeVisible(page, '[data-inbox-popover] [data-inbox-day="Today"]')
          const rows = yield* Effect.promise(() => page.locator('[data-inbox-popover] [data-inbox-row]').count())
          assert.isAtLeast(rows, 2, 'each finished turn is a row')
          // The popover sits beside the rail, inside the window.
          const box = yield* Effect.promise(() => page.locator('[data-inbox-popover]').boundingBox())
          assert.isAtLeast(box?.x ?? 0, 60, 'it opens beside the rail, not over it')
          assert.isAtMost((box?.y ?? 0) + (box?.height ?? 0), 800, 'it stays inside the window')
          yield* paths.shoot(page, 'chrome/inbox-01-popover-desktop.png')

          yield* pressKey(page, 'Escape')
          yield* Effect.promise(() => page.locator('[data-inbox-popover]').waitFor({ state: 'hidden', timeout: 5_000 }))
          yield* Effect.promise(() => page.locator('[data-rail-foot] #open-notifications').click())
          yield* seeVisible(page, '[data-inbox-popover] [data-inbox-open-tab]', 15_000)
          yield* click(page, 'button', 'Mark all read')
          yield* Effect.promise(() => page.locator('[data-rail-foot] [data-badge="open-notifications"]').waitFor({ state: 'detached', timeout: 15_000 }))
          yield* Effect.promise(() => page.locator('[data-inbox-popover] [data-inbox-open-tab]').click())
          yield* seeVisible(page, '#notification-inbox', 30_000)

          const small = yield* open(phone)
          yield* click(small, 'button', 'Menu')
          yield* Effect.promise(() => small.locator('#open-notifications:visible').click())
          yield* Effect.promise(() =>
            small.locator('[data-inbox-popover][role="dialog"] [data-inbox-row]').first().waitFor({ state: 'visible', timeout: 15_000 }),
          )
          const sheet = yield* Effect.promise(() => small.locator('[data-inbox-popover]').boundingBox())
          assert.strictEqual(Math.round(sheet?.width ?? 0), 390, 'the sheet spans the phone')
          assert.isAtLeast(Math.round((sheet?.y ?? 0) + (sheet?.height ?? 0)), 843, 'the sheet rises from the bottom edge')
          yield* paths.shoot(small, 'chrome/inbox-01-popover-phone.png')
          yield* pressKey(small, 'Escape')
          yield* Effect.promise(() => small.locator('[data-inbox-popover]').waitFor({ state: 'detached', timeout: 5_000 }))
          assert.deepStrictEqual(pageErrors, [])
        }).pipe(Effect.scoped),
      // Justified: one dev process, Chromium, two scripted turns and two viewports.
      150_000,
    )
  })
})
