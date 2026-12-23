import { assert, describe, it } from '@effect/vitest'
import type { Page } from '@playwright/test'
import { Effect } from 'effect'
import { fill, platform, press, seeAttached, seeText } from '@notrecode/web-testing'
import { liveTimeout } from '@notrecode/web-testing/live'
import { openLiveSession } from './fixtures/live-app.ts'

// One turn parked on the approval: the run holds the composer busy with an empty draft until the person approves.
const parking = JSON.stringify([{ text: ['Writing.'], toolCalls: [{ name: 'demo_write', params: { text: 'hello' } }] }, { text: ['Saved.'] }])

/** The one right seat: the composer's stable answer to "what does this draft do now" (W10). */
const seat = '[data-part="composer-seat"]'

/** The seat's names, left to right: what the person can do from there. Its place, and what a desktop hides, are `menu-boxes`'. */
const seatLabels = (page: Page) =>
  Effect.promise(() => page.locator(`${seat} button`).evaluateAll(buttons => buttons.map(button => button.getAttribute('aria-label'))))

describe('web: the composer is an Effect UI body the thread view hosts', () => {
  it.layer(platform, { excludeTestServices: true })(it => {
    it.effect(
      'one right seat: Send idle, Stop on a busy empty draft, Steer once there is text, and Stop again when it clears',
      () =>
        Effect.gen(function* () {
          const { open, pageErrors } = yield* openLiveSession(parking)
          const page = yield* open({ name: 'desktop', width: 1280, height: 800 })
          yield* seeAttached(page, '#message-draft')

          // Idle: the right edge is Send's own seat, and it is the only control there.
          assert.deepStrictEqual(yield* seatLabels(page), ['Send'], 'an idle draft has one control at the seat')

          // The run parks on the approval: the draft is empty and the run is going, so the seat itself is Stop.
          yield* fill(page, '#message-draft', 'Write a note')
          yield* press(page, '#message-draft', 'Enter')
          yield* seeText(page, '#approval', 'Demo write')
          assert.deepStrictEqual(yield* seatLabels(page), ['Stop'], 'a busy empty draft leaves Stop at the seat, not a disabled Steer')
          assert.strictEqual(yield* Effect.promise(() => page.locator('#send').count()), 0, 'no Steer crowds the seat while there is nothing to steer with')
          assert.strictEqual(yield* Effect.promise(() => page.locator('#steer-now').count()), 0, 'no send-now crowds the seat either')

          // Text arrives: the seat becomes Queue (DSH's Enter, `web.busyEnter`).
          yield* fill(page, '#message-draft', 'and more')
          assert.deepStrictEqual(yield* seatLabels(page), ['Queue for NOTREcode (Enter)'], 'Queue takes the seat once there is text')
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
      liveTimeout,
    )
  })
})
