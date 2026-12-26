import type { Page } from '@playwright/test'
import { assert, describe, it } from '@effect/vitest'
import { invokeOperation } from '@notrecode/kernel-test/child'
import { desktop, fill, foldContextColumn, openSession, platform, press, seeAttached, seeText } from '@notrecode/web-plugin/testing'
import { Effect, type Schema } from 'effect'

/**
 * The folded context column's icons under a real mouse (owner, 2026-12-26: "when i try to go from the right icon to the
 * popover in diagonale it should still work"): a diagonal path to the open card crosses other icons without switching it
 * (`SafeTriangle`), while stopping on an icon, or moving straight along them, does switch. It needs a layout and mouse
 * coordinates, so it always runs in a browser.
 */

const script = JSON.stringify(Array.from({ length: 4 }, () => ({ text: ['The check is green.'] })))
const icons = '[data-part="context-strip-icon"]'

/** The place in the strip of the icon whose card is open; -1 for none. */
const openIcon = (selector: string) => [...document.querySelectorAll(selector)].findIndex(icon => icon.getAttribute('aria-expanded') === 'true')

const seeOpen = (page: Page, index: number, step: string) =>
  Effect.promise(async () => {
    await page
      .waitForFunction(
        ([selector, at]) => [...document.querySelectorAll(selector)].findIndex(icon => icon.getAttribute('aria-expanded') === 'true') === at,
        [icons, index] as const,
        { timeout: 10_000 },
      )
      .catch(() => undefined)
    assert.strictEqual(await page.evaluate(openIcon, icons), index, step)
  })

const middleOf = (page: Page, index: number) =>
  Effect.promise(async () => {
    const box = await page.locator(icons).nth(index).boundingBox()
    if (box === null) throw new Error(`icon ${index} is not drawn`)
    return { x: box.x + box.width / 2, y: box.y + box.height / 2, top: box.y, left: box.x }
  })

const move = (page: Page, to: { readonly x: number; readonly y: number }, steps: number) => Effect.promise(() => page.mouse.move(to.x, to.y, { steps }))

describe('web: the folded context column under a mouse', () => {
  it.layer(platform, { excludeTestServices: true })(it => {
    it.effect(
      'a diagonal way to the open card keeps it; stopping on another icon or moving along them switches',
      () =>
        Effect.gen(function* () {
          const { open, pageErrors } = yield* openSession(script)
          const page = yield* open(desktop)
          yield* fill(page, '#message-draft', 'Run the check')
          yield* press(page, '#message-draft', 'Enter')
          yield* seeText(page, '#messages', 'The check is green.')
          const attr = (selector: string, name: string) => Effect.promise(() => page.locator(selector).first().getAttribute(name))
          const server = yield* attr('meta[name="notrecode-server"]', 'content')
          const token = yield* attr('meta[name="notrecode-token"]', 'content')
          const threadId = yield* attr('[data-thread-panel]', 'data-thread-panel')
          if (server === null || token === null || threadId === null) return assert.fail('the page names its server, token and thread')
          const call = (operation: string, input: Schema.Json) => invokeOperation({ server, token, operation, input })
          yield* call('todos.write', {
            threadId,
            todos: ['Read the draft model', 'Add the expiry', 'Prove it with tests', 'Write the note'].map(content => ({ content, status: 'pending' })),
          })
          // One round and no more: the goal stops and waits for the person.
          yield* call('goals.create', { threadId, objective: 'Ship the change', maxRounds: 1 })
          yield* foldContextColumn(page)
          yield* seeAttached(page, `${icons}[data-flag="needs"]`)
          const strip = page.locator('[data-part="context-column"][data-folded]')

          const first = yield* middleOf(page, 0)
          const second = yield* middleOf(page, 1)
          yield* move(page, first, 4)
          yield* seeOpen(page, 0, 'resting on the first icon opens its card')
          const card = yield* Effect.promise(() => page.locator('[data-part="context-peek"]').boundingBox())
          if (card === null) return assert.fail('the card is drawn')
          const goal = { x: card.x + card.width - 2, y: card.y + card.height - 5 }
          // Where the straight way to the card's far corner crosses the second icon.
          const y = second.top + 2
          const crossing = { x: first.x + ((goal.x - first.x) * (y - first.y)) / (goal.y - first.y), y }
          assert.isAbove(crossing.x, second.left, 'the way crosses the second icon')

          yield* move(page, crossing, 6)
          yield* move(page, goal, 12)
          assert.strictEqual(yield* Effect.promise(() => page.evaluate(openIcon, icons)), 0, 'the way across the second icon keeps the first card')

          yield* move(page, first, 6)
          yield* move(page, crossing, 6)
          yield* seeOpen(page, 1, 'stopping on the second icon opens its card')

          yield* move(page, first, 6)
          yield* seeOpen(page, 0, 'back on the first icon')
          yield* move(page, second, 6)
          yield* seeOpen(page, 1, 'moving straight along the icons switches')

          yield* move(page, { x: 400, y: 400 }, 4)
          yield* seeOpen(page, -1, 'leaving closes the card')
          assert.strictEqual(yield* Effect.promise(() => strip.innerText()), '', 'the dot on the icon says it needs you: no number beside it')
          assert.deepStrictEqual(pageErrors, [])
        }).pipe(Effect.scoped),
      // Justified: one dev process and Chromium.
      90_000,
    )
  })
})
