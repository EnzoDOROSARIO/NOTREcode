import { assert, describe, it } from '@effect/vitest'
import { Effect } from 'effect'
import { fill, openSession, platform, press, seeText, type Viewport } from './dev-session.ts'

/**
 * DSH's composer row (owner round 5, r5-img7/8): a ⋯ beside the model lists the thread's plugins' actions (Ask a side
 * question, plan mode, Saved prompts…, Rewind…) and the page's Reuse your last message; while a tool runs, its name and
 * clock sit beside the model.
 */

const desktop: Viewport = { name: 'desktop', width: 1280, height: 800 }

/** The menu is placed once the kit wrote its anchor's size on the positioner. */
const placed = () => {
  const popup = document.querySelector('[data-composer-more]')
  return popup instanceof HTMLElement && popup.parentElement !== null && popup.parentElement.style.getPropertyValue('--anchor-width') !== ''
}

describe("web: the composer's more actions and running tool", () => {
  it.layer(platform, { excludeTestServices: true })(it => {
    it.effect(
      'offers the plugins’ actions and Reuse, and shows the running tool with its clock',
      () =>
        Effect.gen(function* () {
          const { open, paths, pageErrors } = yield* openSession(
            JSON.stringify([{ text: ['Hi.'] }, { text: ['Writing.'], toolCalls: [{ name: 'demo_write', params: { text: 'note' } }] }]),
          )
          const page = yield* open(desktop)
          yield* fill(page, '#message-draft', 'First question')
          yield* press(page, '#message-draft', 'Enter')
          yield* seeText(page, '#messages', 'Hi.')

          yield* Effect.promise(() => page.locator('#composer-more').click())
          yield* Effect.promise(() => page.waitForFunction(placed, undefined, { timeout: 10_000 }))
          // The plugins' entries are read when the menu opens (`ui.contributions`): wait for them, not for the frame.
          for (const entry of ['side-chat.btw', 'agent-loop.plan', 'page:reuse'])
            yield* Effect.promise(() => page.locator(`[data-more-entry="${entry}"]`).waitFor({ state: 'visible', timeout: 10_000 }))
          yield* paths.shoot(page, 'web-thread-ux/composer-more-desktop.png')
          yield* Effect.promise(() => page.locator('[data-more-entry="page:reuse"]').click())
          yield* Effect.promise(() =>
            page.waitForFunction(() => document.querySelector<HTMLTextAreaElement>('#message-draft')?.value === 'First question', undefined, {
              timeout: 10_000,
            }),
          )

          // A tool call waits on its approval: the row names it and counts its time.
          yield* fill(page, '#message-draft', 'Write a note')
          yield* press(page, '#message-draft', 'Enter')
          yield* seeText(page, '#approval', 'Demo write')
          const chip = page.locator('[data-running-tool]')
          yield* Effect.promise(() => chip.waitFor({ timeout: 10_000 }))
          yield* Effect.promise(() =>
            page.waitForFunction(() => /^\d+s$/u.test(document.querySelector('[data-running-tool] [data-part="running-time"]')?.textContent ?? ''), undefined, {
              timeout: 10_000,
            }),
          )
          yield* paths.shoot(page, 'web-thread-ux/composer-running-tool-desktop.png')
          yield* Effect.promise(() => page.getByRole('button', { name: 'Approve', exact: true }).click())
          yield* Effect.promise(() => chip.waitFor({ state: 'detached', timeout: 15_000 }))
          assert.deepStrictEqual(pageErrors, [])
        }).pipe(Effect.scoped),
      // Justified: one dev process, Chromium and two scripted turns.
      90_000,
    )
  })
})
