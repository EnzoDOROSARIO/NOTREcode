import { assert, describe, it } from '@effect/vitest'
import type { Page } from '@playwright/test'
import { Effect } from 'effect'
import { openSession, platform, type Viewport } from '@notrecode/web-testing'

/**
 * Opening a tab does not restart the other tabs' streams (plans/17 WB5). The tab collection's Subscriptions restart when
 * a tab joins, and every thread tab subscribed to `agent.events` again: a live preview lost the chunks sent in between,
 * since `agent.events` has no replay. The page now keeps each thread's streams across that restart
 * (`StreamOptions.linger` in `packages/transport/src/client.ts`), which this test sees on the wire: no second `agent.events` or `messages.watch` request
 * for the first thread after another tab opens.
 */
const desktop: Viewport = { name: 'desktop-light', width: 1280, height: 800, colorScheme: 'light' }

const script = JSON.stringify([{ text: ['First ', 'answer.'] }])

const twoTurns = JSON.stringify([{ text: ['First ', 'answer.'] }, { text: ['Second ', 'answer.'] }])
/** Long enough for a loaded host's first cold answer (7 s measured); the bugs these tests catch never recover. */
const bound = 30_000
const shows = (page: Page, text: string) => Effect.promise(() => page.locator('#messages', { hasText: text }).waitFor({ timeout: bound }))
/** The thread the page shows, from its panel: its sidebar row may be drawn later than its answer. */
const shownThread = (page: Page) =>
  Effect.promise(async () => (await page.locator('[data-thread-panel]').filter({ visible: true }).first().getAttribute('data-thread-panel')) ?? '')
const send = (page: Page, text: string) =>
  Effect.promise(async () => {
    await page.locator('#message-draft').fill(text)
    await page.locator('#message-draft').press('Enter')
  })

/** Every request frame the page sends, as text, from the moment it is called (the page reloads to open a new socket). */
const recordFrames = (page: Page) =>
  Effect.promise(async () => {
    const sent: Array<string> = []
    page.on('websocket', socket => socket.on('framesent', frame => sent.push(typeof frame.payload === 'string' ? frame.payload : frame.payload.toString())))
    await page.reload()
    await page.locator('#connection[data-status="connected"]').waitFor({ state: 'attached', timeout: 0 })
    return sent
  })

const requestsFor = (sent: ReadonlyArray<string>, operation: string, threadId: string) =>
  sent.filter(frame => frame.includes(`"operation":"${operation}"`) && frame.includes(threadId)).length

describe('live streams across tabs', () => {
  it.layer(platform, { excludeTestServices: true })(it => {
    it.effect(
      "opening a thread tab keeps the other tab's agent.events and messages.watch subscriptions",
      () =>
        Effect.gen(function* () {
          const { paths, open, pageErrors } = yield* openSession(script)
          const page = yield* open(desktop)
          const sent = yield* recordFrames(page)
          yield* Effect.promise(async () => {
            await page.locator('#message-draft').fill('Hello')
            await page.locator('#message-draft').press('Enter')
            await page.getByText('First answer.').filter({ visible: true }).first().waitFor({ timeout: 0 })
          })
          const threadId = yield* Effect.promise(async () => (await page.locator('[data-thread-panel]').first().getAttribute('data-thread-panel')) ?? '')
          assert.notStrictEqual(threadId, '')
          const before = { events: requestsFor(sent, 'agent.events', threadId), messages: requestsFor(sent, 'messages.watch', threadId) }
          assert.isAtLeast(before.events, 1, 'the thread tab subscribed to agent.events')

          // Another thread tab joins the collection; then the palette's tools.list is a later frame on the same socket.
          yield* Effect.promise(async () => {
            await page.locator('[data-wb-group]:has([data-thread-panel]) [data-wb-menu]').first().click()
            await page.locator('[data-wb-open-kind="thread"]').first().click()
            await page.locator('[data-wb-tab]').nth(1).waitFor()
            await page.keyboard.press('ControlOrMeta+K')
            await page.locator('#palette-input').fill('runs list')
            // An operation row exists only once tools.list answered: a request sent after the tab opened.
            await page.locator('#palette [data-value^="tool:"]').first().waitFor({ timeout: 0 })
          })
          yield* paths.shoot(page, 'desktop-live-streams-01-two-tabs.png')
          assert.strictEqual(requestsFor(sent, 'agent.events', threadId), before.events, 'agent.events was not requested again')
          assert.strictEqual(requestsFor(sent, 'messages.watch', threadId), before.messages, 'messages.watch was not requested again')
          assert.deepStrictEqual(pageErrors, [], 'no page errors')
          yield* Effect.promise(() => page.close())
        }),
      // Justified: one dev process, Chromium and one scripted turn.
      60_000,
    )

    it.effect(
      'switching back to a thread within the kept-stream grace draws its messages again',
      () =>
        Effect.gen(function* () {
          const { open, pageErrors } = yield* openSession(twoTurns)
          const page = yield* open(desktop)

          yield* send(page, 'Alpha')
          yield* shows(page, 'First answer.')
          const first = yield* shownThread(page)
          assert.notStrictEqual(first, '')

          yield* Effect.promise(() => page.locator('#sidebar-new-thread').click())
          yield* send(page, 'Beta')
          yield* shows(page, 'Second answer.')
          const second = yield* shownThread(page)
          assert.notStrictEqual(second, '')
          assert.notStrictEqual(second, first, 'the second message opened its own thread')

          // Back within the 5 s grace: the kept `messages:<id>` queue already spent its snapshot.
          yield* Effect.promise(() => page.locator(`#select-${first}`).click())
          yield* shows(page, 'First answer.')
          yield* Effect.promise(() => page.locator(`#select-${second}`).click())
          yield* shows(page, 'Second answer.')
          yield* Effect.promise(() => page.locator(`#select-${first}`).click())
          yield* shows(page, 'First answer.')

          assert.deepStrictEqual(pageErrors, [], 'no page errors')
          yield* Effect.promise(() => page.close())
        }),
      // Justified: one dev process, Chromium and two scripted turns: 62 s measured on a loaded fleet host.
      120_000,
    )
  })
})
