import { assert, describe, it } from '@effect/vitest'
import type { Page } from '@playwright/test'
import { Effect } from 'effect'
import { fill, openSession, platform, press, pressKey, seeAttached, seeText, type Viewport, composerValue } from './dev-session.ts'

const viewports: ReadonlyArray<Viewport> = [
  { name: 'desktop', width: 1280, height: 800 },
  { name: 'phone', width: 390, height: 844, touch: true },
]

const script = JSON.stringify(viewports.map(viewport => ({ text: [`Answered (${viewport.name}).`] })))

// One turn parked on the approval: the run holds the composer busy with an empty draft until the person approves.
const parking = JSON.stringify([{ text: ['Writing.'], toolCalls: [{ name: 'demo_write', params: { text: 'hello' } }] }, { text: ['Saved.'] }])

const draft = (page: Page) => Effect.promise(() => composerValue(page.locator('#message-draft')))

/** The one right seat: the composer's stable answer to "what does this draft do now" (W10). */
const seat = '[data-part="composer-seat"]'

/** The seat's names, left to right: what the person can do from the right edge of the composer. */
const seatLabels = (page: Page) =>
  Effect.promise(() => page.locator(`${seat} button`).evaluateAll(buttons => buttons.map(button => button.getAttribute('aria-label'))))

/** The context column opens on the created thread. Measure the seat against its own bar, not the viewport. */
const seatInset = (page: Page) =>
  Effect.promise(() =>
    page.locator(seat).evaluate(element => {
      const bar = element.closest('[data-part="composer-bar"]')
      if (bar === null) throw new Error('The seat is not inside the composer bar')
      return bar.getBoundingClientRect().right - element.getBoundingClientRect().right
    }),
  )

/**
 * The composer bar's words a person reads: a key hint inside a screen-reader-only span is a 1 px box, so a hint that
 * sizes the layout means the bar prints a keyboard instruction a touch screen cannot follow.
 */
const printedHints = (page: Page) =>
  Effect.promise(() =>
    page.evaluate(selector => {
      const bar = document.querySelector(selector)
      if (bar === null) return ['no composer bar']
      const printed: Array<string> = []
      for (const node of bar.querySelectorAll('*')) {
        const own = Array.from(node.childNodes)
          .filter(child => child.nodeType === 3)
          .map(child => child.textContent ?? '')
          .join('')
        if (!/(Enter|⌘|Ctrl)/u.test(own)) continue
        const box = node.getBoundingClientRect()
        if (box.height > 4 && box.width > 4) printed.push(own.trim())
      }
      return printed
    }, '[data-part="composer-bar"]'),
  )

describe('web: the composer is an Effect UI body the thread view hosts', () => {
  it.layer(platform, { excludeTestServices: true })(it => {
    it.effect(
      'Shift+Enter keeps typing, Enter sends and clears the field, `/` on an empty field opens the commands',
      () =>
        Effect.gen(function* () {
          const { paths, open, pageErrors } = yield* openSession(script)
          for (const viewport of viewports) {
            const page = yield* open(viewport)
            const shoot = (name: string) => paths.shoot(page, `composer-${viewport.name}-${name}.png`)
            yield* seeAttached(page, '#message-draft')
            const send = page.locator('#send')
            assert.isTrue(yield* Effect.promise(() => send.isDisabled()), 'Send waits for text')
            assert.deepStrictEqual(yield* printedHints(page), [], 'the bar prints no hint a touch screen cannot follow')

            yield* Effect.promise(() => page.locator('#message-draft').click())
            yield* Effect.promise(() => page.keyboard.type('First line'))
            yield* pressKey(page, 'Shift+Enter')
            yield* Effect.promise(() => page.keyboard.type(`second (${viewport.name})`))
            assert.strictEqual(yield* draft(page), `First line\nsecond (${viewport.name})`)
            assert.isFalse(yield* Effect.promise(() => send.isDisabled()), 'Send takes the draft')
            yield* shoot('01-draft')

            yield* pressKey(page, 'Enter')
            yield* seeText(page, '#messages', `Answered (${viewport.name}).`)
            assert.strictEqual(yield* draft(page), '', 'a sent draft leaves the field')
            yield* shoot('02-sent')

            yield* Effect.promise(() => page.locator('#message-draft').focus())
            // `/` is typed, and the card's slash menu offers DSH's commands (a fresh home has no skills).
            yield* pressKey(page, '/')
            yield* seeText(page, '[role="listbox"][aria-label="Mentions and commands"]', '/file')
            assert.strictEqual(yield* draft(page), '/', 'the slash is a character the field keeps')
            yield* pressKey(page, 'Escape')
            yield* Effect.promise(() => page.close())
          }
          assert.deepStrictEqual(pageErrors, [])
        }).pipe(Effect.scoped),
      // Boots the dev server (Vite + runtime) and Chromium, then one turn per viewport.
      60_000,
    )

    it.effect(
      'one right seat: Send idle, Stop on a busy empty draft, Steer once there is text, and Stop again when it clears',
      () =>
        Effect.gen(function* () {
          const { open, pageErrors } = yield* openSession(parking)
          const page = yield* open({ name: 'desktop', width: 1280, height: 800 })
          yield* seeAttached(page, '#message-draft')

          // Idle: the right edge is Send's own seat, and it is the only control there.
          assert.deepStrictEqual(yield* seatLabels(page), ['Send'], 'an idle draft has one control at the seat')
          const idle = yield* seatInset(page)

          // The run parks on the approval: the draft is empty and the run is going, so the seat itself is Stop.
          yield* fill(page, '#message-draft', 'Write a note')
          yield* press(page, '#message-draft', 'Enter')
          yield* seeText(page, '#approval', 'Demo write')
          assert.deepStrictEqual(yield* seatLabels(page), ['Stop'], 'a busy empty draft leaves Stop at the seat, not a disabled Steer')
          assert.strictEqual(yield* Effect.promise(() => page.locator('#send').count()), 0, 'no Steer crowds the seat while there is nothing to steer with')
          assert.strictEqual(yield* Effect.promise(() => page.locator('#steer-now').count()), 0, 'no send-now crowds the seat either')
          assert.closeTo(yield* seatInset(page), idle, 1, 'Stop takes the seat Send held inside the composer')

          // Text arrives: the seat becomes Queue (DSH's Enter, `web.busyEnter`), alone on a desktop as DSH's is: a keyboard
          // has Alt+Enter to steer and Mod+Enter to send now, so their buttons draw only for a touch screen.
          yield* fill(page, '#message-draft', 'and more')
          assert.deepStrictEqual(yield* seatLabels(page), ['Queue for maocode (Enter)'], 'Queue takes the seat once there is text')
          assert.isFalse(yield* Effect.promise(() => page.locator('#steer').isVisible()), 'a desktop seat stands alone')
          assert.isFalse(yield* Effect.promise(() => page.locator('#interrupt').isVisible()), 'Stop waits for an empty draft on a desktop')
          assert.deepStrictEqual(
            yield* Effect.promise(() => page.locator('#steer-now').getAttribute('aria-label')),
            'Interrupt and send now (⌘/Ctrl+Enter)',
            'send-now stays reachable beside Steer',
          )

          // The draft empties again: Stop returns to the seat, and no disabled Steer is left crowding it.
          yield* fill(page, '#message-draft', '')
          assert.deepStrictEqual(yield* seatLabels(page), ['Stop'], 'an emptied draft returns Stop to the seat')

          yield* Effect.promise(() => page.getByRole('button', { name: 'Allow once', exact: true }).click())
          yield* seeText(page, '#messages', 'Saved.')
          assert.deepStrictEqual(pageErrors, [])
          yield* Effect.promise(() => page.close())
        }).pipe(Effect.scoped),
      // Justified: one dev process and Chromium, one scripted turn parked on an approval.
      60_000,
    )
  })
})
