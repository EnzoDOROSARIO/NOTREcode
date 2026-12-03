import { assert, describe, it } from '@effect/vitest'
import { Effect } from 'effect'
import { fill, openSession, platform, press, seeText, type Viewport } from './dev-session.ts'

/**
 * The thread message queue in the page (DSH's queue): Alt+Enter while a turn runs queues the draft in the composer's
 * dock instead of steering the turn with it; a queued row can be removed; once the turn completes, the next queued
 * message goes out as its own turn. The turn is held on the demo tool's approval, so it runs as long as the test needs.
 */

const desktop: Viewport = { name: 'desktop', width: 1280, height: 800 }
const phone: Viewport = { name: 'phone', width: 390, height: 844, touch: true }

const script = JSON.stringify([
  { text: ['Writing.'], toolCalls: [{ name: 'demo_write', params: { text: 'note' } }] },
  { text: ['Saved.'] },
  { text: ['Queued one answered.'] },
])

describe('web: the thread message queue', () => {
  it.layer(platform, { excludeTestServices: true })(it => {
    for (const viewport of [desktop, phone])
      it.effect(
        `queues with Alt+Enter while the turn runs, removes one, and sends the next as its own turn at ${viewport.width} px`,
        () =>
          Effect.gen(function* () {
            const { open, pageErrors, paths } = yield* openSession(script)
            const page = yield* open(viewport)
            // The new-thread page has no thread, so the plan has nothing to pin: the chip draws nothing, never a retry.
            yield* Effect.promise(() => page.locator('[data-agent-plan]').first().waitFor({ state: 'attached', timeout: 10_000 }))
            assert.strictEqual(yield* Effect.promise(() => page.locator('[data-agent-plan-action="retry"]').count()), 0, 'no plan retry on the new-thread page')
            yield* fill(page, '#message-draft', 'Write a note')
            yield* press(page, '#message-draft', 'Enter')
            yield* seeText(page, '#approval', 'Demo write')

            yield* fill(page, '#message-draft', 'then the tests')
            yield* press(page, '#message-draft', 'Alt+Enter')
            yield* seeText(page, '[data-part="queue"]', 'Queued · then the tests')
            yield* fill(page, '#message-draft', 'and a typo')
            yield* press(page, '#message-draft', 'Alt+Enter')
            yield* seeText(page, '[data-part="queue"]', 'Queued · and a typo')
            // The dock's plugin items read the thread the page created, not the new-thread page they first drew on: the plan
            // has no steps, so its chip is hidden, never a "Plan unavailable — retry" read against no thread.
            yield* Effect.promise(() => page.locator('[data-agent-plan="empty"]').waitFor({ state: 'attached', timeout: 10_000 }))
            assert.strictEqual(yield* Effect.promise(() => page.locator('[data-agent-plan-action="retry"]').count()), 0, 'the plan chip read the thread')
            yield* paths.shoot(page, `message-queue-${viewport.name}-01-queued.png`)
            assert.strictEqual(
              yield* Effect.promise(() => page.locator('#messages', { hasText: 'then the tests' }).count()),
              0,
              'a queued message is not posted: the running turn never reads it',
            )
            yield* Effect.promise(() => page.locator('[data-queued]', { hasText: 'and a typo' }).locator('[data-queue-action="remove"]').click())
            yield* Effect.promise(() => page.locator('[data-queued]', { hasText: 'and a typo' }).waitFor({ state: 'detached', timeout: 10_000 }))

            // The turn completes; the queued message is its next turn.
            yield* Effect.promise(() => page.locator('#approval button', { hasText: 'Approve' }).first().click())
            yield* seeText(page, '#messages', 'then the tests')
            yield* seeText(page, '#messages', 'Queued one answered.')
            yield* Effect.promise(() => page.locator('[data-queued]').first().waitFor({ state: 'detached', timeout: 10_000 }))
            assert.strictEqual(yield* Effect.promise(() => page.locator('#messages', { hasText: 'and a typo' }).count()), 0, 'the removed one never went out')
            yield* paths.shoot(page, `message-queue-${viewport.name}-02-sent.png`)
            assert.deepStrictEqual(pageErrors, [])
          }).pipe(Effect.scoped),
        // Justified: one dev process and Chromium, a held turn and the one it queued.
        90_000,
      )
  })
})
