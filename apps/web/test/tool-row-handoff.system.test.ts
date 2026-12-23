import { assert, describe, it } from '@effect/vitest'
import { Effect } from 'effect'
import { fill, platform, press, seeAttached, seeText, type Viewport } from '@notrecode/web-testing'
import { liveTimeout } from '@notrecode/web-testing/live'
import { openLiveSession } from './fixtures/live-app.ts'

/**
 * An open tool disclosure is still the row the person opened after its call is released and the step posts, in the
 * real app.
 *
 * The thread answers once first, so the page already follows it when the gated turn starts: `agent.events` sends only
 * what comes after a page subscribed. A page that joins during the wait reads it from the run instead.
 *
 * The turn parks on a gated tool call (`demo_write`, approval mode ask). The person opens the row and leaves the focus
 * on its head; releasing the call answers the approval card, the call finishes and the next step posts under it.
 * The row must stay one row, open, the node they touched, with the focus still on its head. That next step parks on a
 * call of its own, so the turn is still running when the row is read. Releasing that one ends the turn, which folds its
 * work under one line: the opened row keeps the fold open, its node and the focus.
 *
 * The release below is the Approve button's own click event, not a pointer press: a pointer press moves the focus to
 * the card, and the card unmounts with the answer, so the browser would drop the focus whoever owned it. Everything
 * else is the app's real path: the scripted model, the loop's approval gate, the posted step.
 *
 * Screenshots under `apps/web/artifacts/g2-tool-row-handoff/` with `NOTRECODE_SCREENSHOTS=1`.
 */

const viewports: ReadonlyArray<Viewport> = [
  { name: 'desktop-light', width: 1280, height: 800, colorScheme: 'light' },
  { name: 'desktop-dark', width: 1280, height: 800, colorScheme: 'dark' },
  { name: 'phone-light', width: 390, height: 844, colorScheme: 'light', touch: true },
  { name: 'phone-dark', width: 390, height: 844, colorScheme: 'dark', touch: true },
]

const toolRow = '#messages [data-part="tool"][data-call="note"]'
const toolHead = `${toolRow} [data-part="tool-head"]`
const toolBody = `${toolRow} [data-part="tool-body"]`

/** Per viewport: a plain answer, then one turn that writes a note behind the approval gate and waits on the next one. */
const script = JSON.stringify(
  viewports.flatMap(() => [
    { text: ['Ready.'] },
    { text: ['Writing.'], toolCalls: [{ id: 'note', name: 'demo_write', params: { text: 'hello' } }] },
    { text: ['Saved.'], toolCalls: [{ id: 'next', name: 'demo_write', params: { text: 'and again' } }] },
    { text: ['All done.'] },
  ]),
)

describe('an open tool disclosure keeps its row through the release of its call', () => {
  it.layer(platform, { excludeTestServices: true })(it => {
    it.effect(
      'stays open, the same node, with the focus the person left on its head',
      () =>
        Effect.gen(function* () {
          const { paths, open, pageErrors } = yield* openLiveSession(script)
          for (const viewport of viewports) {
            const page = yield* open(viewport)
            const shoot = (name: string) => paths.shoot(page, `g2-tool-row-handoff/${viewport.name}-${name}.png`)

            yield* fill(page, '#message-draft', 'Hello')
            yield* press(page, '#message-draft', 'Enter')
            yield* seeText(page, '#messages', 'Ready.')
            yield* seeAttached(page, '#run-state[data-state="completed"]')
            yield* fill(page, '#message-draft', 'Write a note')
            yield* press(page, '#message-draft', 'Enter')
            // A phone keeps its keyboard up while a row is pressed: the person puts it away before they read.
            if (viewport.touch === true) yield* Effect.promise(() => page.locator('#message-draft').blur())
            yield* seeText(page, '#approval', 'Demo write')
            yield* seeAttached(page, toolRow)
            assert.strictEqual(yield* Effect.promise(() => page.locator(toolRow).count()), 1, 'one row for the parked call')

            // The dark pages load again during the wait: the run says which call it waits on, so the call still reads as
            // waiting, with no Working clock, and the rest of the case holds for a page that joined late too.
            if (viewport.colorScheme === 'dark') {
              yield* Effect.promise(() => page.reload())
              yield* seeText(page, '#approval', 'Demo write')
              yield* seeAttached(page, `${toolRow}[data-status="approval"]`)
              assert.strictEqual(yield* Effect.promise(() => page.locator('#thread-working').count()), 0, 'a parked turn does no work')
            }

            yield* Effect.promise(() => page.locator(toolHead).first().click())
            // The press redraws the row on the next frame: wait for it rather than read the attribute in the same tick.
            yield* seeAttached(page, `${toolHead}[aria-expanded="true"]`)
            assert.strictEqual(yield* Effect.promise(() => page.locator(toolHead).first().getAttribute('aria-expanded')), 'true', 'the person opened the row')
            assert.strictEqual(
              yield* Effect.promise(() => page.evaluate(() => (document.activeElement === null ? null : document.activeElement.getAttribute('data-part')))),
              'tool-head',
              'the head the person pressed holds the focus',
            )
            // The node they opened, marked on itself: a replaced row loses the mark with the node.
            yield* Effect.promise(() =>
              page
                .locator(toolRow)
                .first()
                .evaluate(node => node.setAttribute('data-g2-opened', 'live')),
            )
            yield* shoot('01-live-open')

            yield* Effect.promise(() => page.getByRole('button', { name: 'Allow once', exact: true }).dispatchEvent('click'))
            yield* seeText(page, '#messages', 'Saved.')
            yield* seeAttached(page, `${toolRow}[data-status="done"]`)
            yield* seeAttached(page, '#messages [data-part="tool"][data-call="next"][data-status="approval"]')

            assert.strictEqual(yield* Effect.promise(() => page.locator(toolRow).count()), 1, 'the released call is still one row')
            assert.strictEqual(
              yield* Effect.promise(() => page.locator(`${toolRow}[data-g2-opened="live"]`).count()),
              1,
              'the row after the release is the node the person opened',
            )
            assert.strictEqual(yield* Effect.promise(() => page.locator(toolHead).first().getAttribute('aria-expanded')), 'true', 'the row is still open')
            assert.strictEqual(
              yield* Effect.promise(() => page.evaluate(() => (document.activeElement === null ? null : document.activeElement.getAttribute('data-part')))),
              'tool-head',
              'the focus never left the head',
            )
            yield* seeText(page, toolBody, 'hello')
            yield* shoot('02-posted-open')

            yield* Effect.promise(() => page.getByRole('button', { name: 'Allow once', exact: true }).dispatchEvent('click'))
            yield* seeText(page, '#messages', 'All done.')
            yield* seeAttached(page, '#run-state[data-state="completed"]')
            yield* seeAttached(page, `[data-part="fold-group"] ${toolRow.replace('#messages ', '')}`)
            assert.strictEqual(
              yield* Effect.promise(() => page.locator(`${toolRow}[data-g2-opened="live"]`).count()),
              1,
              'the row in the folded turn is the node the person opened',
            )
            assert.strictEqual(
              yield* Effect.promise(() => page.locator(toolHead).first().getAttribute('aria-expanded')),
              'true',
              'the folded turn keeps it open',
            )
            assert.strictEqual(
              yield* Effect.promise(() => page.evaluate(() => (document.activeElement === null ? null : document.activeElement.getAttribute('data-part')))),
              'tool-head',
              'the focus stays on the head when the turn ends',
            )
            yield* shoot('03-turn-folded')
            yield* Effect.promise(() => page.close())
          }
          assert.deepStrictEqual(pageErrors, [])
        }).pipe(Effect.scoped),
      liveTimeout,
    )
  })
})
