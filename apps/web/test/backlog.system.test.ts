import { assert, describe, it } from '@effect/vitest'
import { Effect } from 'effect'
import {
  click,
  fill,
  openMenu,
  openSession,
  openSettings,
  platform,
  press,
  pressKey,
  seeAttached,
  seeText,
  seeVisible,
  settingsTab,
  type Viewport,
} from './dev-session.ts'

const viewports: ReadonlyArray<Viewport> = [
  { name: 'desktop', width: 1280, height: 800 },
  { name: 'phone', width: 390, height: 844 },
]

const phone = (viewport: Viewport) => viewport.width < 640

/** Each pass starts an agent on its item: one scripted answer per pass, held in review by the backlog's gate. */
const script = JSON.stringify([{ text: ['Fixed the login form.'] }, { text: ['Fixed the login form.'] }])

const cardIn = (column: string, title: string) => `#backlog-column-${column} button:has-text("${title}")`

describe('web: backlog board', () => {
  it.layer(platform, { excludeTestServices: true })(it => {
    it.effect(
      'the Board shows once Settings turns the plugin on, adds an item, moves it with the keyboard, comments, starts an agent that lands in review, and accepts the review when the card moves to done',
      () =>
        Effect.gen(function* () {
          const { paths, open, pageErrors } = yield* openSession(script)
          for (const viewport of viewports) {
            const page = yield* open(viewport)
            const shoot = (name: string) => paths.shoot(page, `backlog-${viewport.name}-${name}.png`)
            const title = `Fix login (${viewport.name})`
            if (!phone(viewport)) {
              // The plugin is off on a fresh installation: no Board button until Settings › Plugins turns it on (user
              // feedback 2026-11-25 item 7: a launcher that only says "turn the plugin on" was a dead end).
              yield* seeAttached(page, '#open-settings')
              assert.strictEqual(yield* Effect.promise(() => page.locator('#open-board').count()), 0, 'no Board while the backlog is off')
              yield* openSettings(page, viewport)
              yield* settingsTab(page, 'Plugins')
              yield* fill(page, '#plugin-search', 'backlog')
              yield* Effect.promise(() => page.locator('#plugin-toggle-backlog').click())
              yield* seeAttached(page, '#plugin-list li[data-plugin="backlog"][data-status="enabled"]')
              yield* Effect.promise(() => page.keyboard.press('Escape'))
              // The rail foot lays its controls out at one size: a Board launcher keeping the wide ghost chrome (92x40 at
              // x=-15 inside the 60 px rail) had its label clipped and sat on the Notifications row.
              yield* Effect.promise(() => page.locator('#open-board').waitFor({ state: 'visible', timeout: 5_000 }))
              const sizes = yield* Effect.promise(async () => ({
                board: await page.locator('#open-board').boundingBox(),
                sibling: await page.locator('[data-rail-foot] button[title="Notifications"]').boundingBox(),
                rail: await page.locator('[data-rail-foot]').boundingBox(),
              }))
              if (sizes.board === null || sizes.sibling === null || sizes.rail === null)
                throw new Error('the rail foot did not lay out the Board launcher, a neighbour and the rail itself')
              assert.strictEqual(sizes.board.width, sizes.sibling.width, 'the Board launcher is as wide as the rail’s other controls')
              assert.isAtLeast(sizes.board.x, sizes.rail.x, 'the Board launcher starts inside the rail')
            }
            yield* openMenu(page, viewport)
            yield* click(page, 'button', 'Board')
            // Drawn, not merely attached: the island's host is an element of its own, and a `hidden` left on it kept the
            // whole board out of the layout (the board was in the DOM and invisible).
            yield* seeVisible(page, '#backlog')
            yield* seeVisible(page, '#backlog-column-todo')
            yield* Effect.promise(async () => {
              await page.goBack()
              await page.locator('#backlog').waitFor({ state: 'hidden', timeout: 5000 })
              await page.goForward()
              await page.locator('#backlog').waitFor({ state: 'visible', timeout: 5000 })
              await page.evaluate(() => {
                const url = new URL(location.href)
                url.searchParams.set('boardFilter', 'attention')
                history.pushState(null, '', url)
              })
              await page.goBack()
              await page.goForward()
              await page.waitForFunction(() => document.querySelector<HTMLSelectElement>('#backlog-filter')?.value === 'attention', { timeout: 5000 })
            })
            yield* Effect.promise(() => page.selectOption('#backlog-filter', 'all'))
            yield* fill(page, '#backlog-new', title)
            yield* press(page, '#backlog-new', 'Enter')
            yield* seeAttached(page, cardIn('todo', title))

            // Keyboard: → moves the focused card one column.
            yield* Effect.promise(() => page.locator(cardIn('todo', title)).focus())
            yield* Effect.promise(() => page.keyboard.press('ArrowRight'))
            yield* seeAttached(page, cardIn('doing', title))
            yield* Effect.promise(() => page.locator('#backlog-column-doing').scrollIntoViewIfNeeded())
            yield* shoot('01-board')

            yield* Effect.promise(() => page.locator(cardIn('doing', title)).click())
            yield* seeAttached(page, '#backlog-sheet')
            yield* fill(page, '#backlog-comment', 'Repro on Safari only')
            yield* press(page, '#backlog-comment', 'Enter')
            yield* seeText(page, '#backlog-sheet', 'Repro on Safari only')
            yield* shoot('02-item')

            // Back to todo through the sheet's status select, then start an agent: the run ends in a review gate.
            yield* Effect.promise(() => page.selectOption('#backlog-status', 'todo'))
            yield* seeAttached(page, cardIn('todo', title))
            yield* seeAttached(page, '#backlog-start')
            yield* Effect.promise(() => page.locator('#backlog-start').click())
            yield* seeAttached(page, cardIn('review', title))
            yield* seeText(page, '#backlog-attention', 'review')
            yield* shoot('03-in-review')

            if (!phone(viewport)) {
              // Drag: a person drags the reviewed card to done (the sheet closes first; it covers the last columns).
              // The review is still pending, so the board asks first; Escape cancels and nothing moves.
              yield* Effect.promise(() => page.locator('#backlog-sheet-close').click())
              yield* Effect.promise(() => page.locator(cardIn('review', title)).dragTo(page.locator('#backlog-column-done')))
              yield* seeText(page, '#backlog-confirm', 'accept the review and move to done?')
              yield* press(page, '#backlog-accept-confirm', 'Escape')
              yield* Effect.promise(() => page.locator('#backlog-confirm[hidden]').waitFor({ state: 'attached', timeout: 0 }))
              yield* seeAttached(page, cardIn('review', title))
              yield* Effect.promise(() => page.locator(cardIn('review', title)).dragTo(page.locator('#backlog-column-done')))
            }
            // Phone: the sheet's status select asks the same question.
            if (phone(viewport)) yield* Effect.promise(() => page.selectOption('#backlog-status', 'done'))
            yield* seeText(page, '#backlog-confirm', 'accept the review and move to done?')
            yield* shoot('04-confirm')
            yield* Effect.promise(() => page.locator('#backlog-accept-confirm').click())
            yield* seeAttached(page, cardIn('done', title))
            yield* shoot('05-done')
            if (phone(viewport)) {
              yield* press(page, '#backlog-sheet-close', 'Escape')
              yield* Effect.promise(() => page.locator('#backlog-sheet').waitFor({ state: 'detached', timeout: 0 }))
            }

            // Keyboard: ↑ / ↓ move the caret between the cards of one column, and Enter opens the one it reached. No
            // card changes column — → and ← are the keys that do that, and the ends of a column are boundaries. Both
            // viewports share the session, so the pass counts the cards it finds and adds its own on top.
            const cardsIn = () => Promise.all(['todo', 'doing', 'done'].map(column => page.locator(`#backlog-column-${column} button`).count()))
            const [beforeTodo = 0, beforeDoing = 0, beforeDone = 0] = yield* Effect.promise(cardsIn)
            const names = [`Caret one (${viewport.name})`, `Caret two (${viewport.name})`]
            for (const name of names) {
              yield* fill(page, '#backlog-new', name)
              yield* press(page, '#backlog-new', 'Enter')
              yield* seeAttached(page, cardIn('todo', name))
            }
            const todo = page.locator('#backlog-column-todo button')
            // The board's order is its own (newest first): the column names the row, and the keys walk it.
            const row = yield* Effect.promise(() => todo.evaluateAll(cards => cards.map(card => card.getAttribute('aria-label') ?? '')))
            const [firstCard = '', nextCard = ''] = row
            assert.deepStrictEqual(
              [firstCard, nextCard].map(label => names.some(name => label.includes(name))),
              [true, true],
              'this pass’s two cards sit next to each other at the top of the column',
            )
            const focusedCard = () => page.evaluate(() => document.activeElement?.getAttribute('aria-label') ?? '')
            yield* Effect.promise(() => todo.first().focus())
            // The first card of a column is its boundary: ↑ moves nothing and takes nothing out of the column.
            yield* pressKey(page, 'ArrowUp')
            assert.strictEqual(yield* Effect.promise(focusedCard), firstCard, '↑ at the top of a column stays on the card')
            yield* pressKey(page, 'ArrowDown')
            assert.strictEqual(yield* Effect.promise(focusedCard), nextCard, '↓ moves the caret to the next card of its column')
            yield* pressKey(page, 'Enter')
            const reached = names.find(name => nextCard.includes(name))
            assert.isDefined(reached, 'the card the caret reached is one of the two new ones')
            yield* seeText(page, '#backlog-sheet', reached)
            yield* Effect.promise(() => page.locator('#backlog-sheet-close').click())
            yield* Effect.promise(() => page.locator('#backlog-sheet').waitFor({ state: 'detached', timeout: 0 }))
            assert.deepStrictEqual(
              yield* Effect.promise(cardsIn),
              [beforeTodo + 2, beforeDoing, beforeDone],
              'the arrows that move the caret leave every card in the column it was in',
            )
            yield* press(page, '#backlog-close', 'Escape')
            // Escape closes the open sheet, then the board.
            yield* Effect.promise(() => page.locator('#backlog').waitFor({ state: 'detached', timeout: 0 }))
            yield* Effect.promise(() => page.close())
          }
          assert.deepStrictEqual(pageErrors, [])
        }).pipe(Effect.scoped),
      // Boots the dev server (Vite + runtime) and Chromium, then two viewports; the desktop pass runs one agent turn.
      90_000,
    )
  })
})
