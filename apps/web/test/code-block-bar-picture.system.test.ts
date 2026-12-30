import { assert, describe, it } from '@effect/vitest'
import type { Page } from '@playwright/test'
import { Effect } from 'effect'
import { fill, openSession, platform, press, seeAttached, type Viewport } from '@notrecode/web-testing'

/**
 * The bar of a fenced block, in a real browser at 1280 and 390 px (owner ask ^ekhmzxqr: a Copy / Run split, evidence
 * ^pctr7kqm). Copy leads; the chevron beside it opens the block's commands (Run in terminal, Run in a new terminal,
 * Open in <app>) in a menu, so a phone's frame keeps every press inside it. The Run rows are the page's own actions;
 * Open in <app> is contributed only on a macOS machine that has a terminal app, and no host of the fleet is one, so the
 * harness draws that command in the page's own nodes: a third button beside the others where a tree has no split yet (the
 * bar `main` draws), and a row in the open menu. The words are the data it gives the page.
 *
 * Run on a tree without the split, the first case fails on the press a 390 px frame has no room for, and writes `main`'s
 * bar; on the split it passes and writes the split closed, and the second case writes it open. `NOTRECODE_SCREENSHOTS=1`
 * writes the pictures to `apps/web/artifacts/ghostty/`.
 */

const viewports: ReadonlyArray<Viewport> = [
  { name: 'desktop', width: 1280, height: 800 },
  { name: 'phone', width: 390, height: 844, touch: true },
]

const block = ['```sh', '# the app, then a check', 'pnpm dev &', '', 'curl -s localhost:3000/health', '```'].join('\n')
const turns = [{ text: [block] }]
const composer = '#message-draft'
const frame = '[data-markdown-code]'
const split = '[data-code-split]'
const copy = '[data-copy-code]'
const chevron = '[data-code-menu]'
/** The menu the chevron opens, inside the block's own frame: the page draws other menus' popups too, hidden. */
const menu = `${frame} [data-menu-popup]`

/** A block's message in the page, at one viewport, ready to be measured. */
const shown = (page: Page) =>
  Effect.gen(function* () {
    yield* Effect.promise(() => page.addStyleTag({ content: '[data-meter]{visibility:hidden!important}' }))
    yield* fill(page, composer, 'Show the commands')
    yield* press(page, composer, 'Enter')
    yield* seeAttached(page, copy)
  })

/** Whether this tree draws the split: the chevron the split adds, and `main` has not. */
const hasSplit = (page: Page) => Effect.promise(() => page.locator(chevron).count()).pipe(Effect.map(count => count > 0))

/**
 * On a tree without the split a Mac's bar holds one more press than the page draws: this adds it in the page's own button
 * node, so the measurement is the bar the owner would have seen.
 */
const contribute = (page: Page) =>
  Effect.promise(() =>
    page.evaluate(() => {
      const bar = document.querySelector('[data-markdown-code]')
      const from = bar?.querySelector('[data-code-action]')
      if (!(bar instanceof HTMLElement) || !(from instanceof HTMLElement)) return
      if (bar.querySelector('[data-code-action="terminal/open-app"]') !== null) return
      const ghostty = from.cloneNode(true)
      if (!(ghostty instanceof HTMLElement)) return
      ghostty.setAttribute('data-code-action', 'terminal/open-app')
      ghostty.textContent = 'Open in Ghostty'
      from.before(ghostty)
    }),
  )

/** The bar from the page: every press it draws, its box, and the ones the frame has no room for. */
const measure = (page: Page) =>
  Effect.promise(() =>
    page.evaluate(
      ([frameSelector, splitSelector]) => {
        const bar = document.querySelector(frameSelector)
        if (bar === null) return null
        const edge = bar.getBoundingClientRect()
        const presses = [...bar.querySelectorAll('button')].filter(press => press.getClientRects().length > 0)

        return {
          split: bar.querySelector(splitSelector) !== null,
          items: presses.map(press => {
            const rect = press.getBoundingClientRect()

            return { words: press.textContent ?? '', cut: rect.right > edge.right + 1 || rect.left < edge.left - 1, width: rect.width, height: rect.height }
          }),
          languageLines: bar.querySelector('[data-code-language]')?.getBoundingClientRect().height ?? 0,
          page: document.documentElement.scrollWidth <= document.documentElement.clientWidth,
        }
      },
      [frame, split] as const,
    ),
  )

const highlighted = (page: Page) =>
  Effect.promise(() => page.evaluate(menuSelector => document.querySelector(`${menuSelector} [data-highlighted]`)?.textContent ?? '', menu))

describe('The bar of a code block, with the split its commands open', () => {
  it.layer(platform, { excludeTestServices: true })(it => {
    it.effect(
      'keeps every press inside the frame, at 1280 and 390 px',
      () =>
        Effect.gen(function* () {
          const { paths, open, pageErrors } = yield* openSession(JSON.stringify([...turns, ...turns]), { devArgs: ['--default-model', 'scripted/default'] })
          for (const viewport of viewports) {
            const page = yield* open(viewport)
            yield* shown(page)
            const splitHere = yield* hasSplit(page)
            if (!splitHere) yield* contribute(page)
            const bar = yield* measure(page)
            assert.isNotNull(bar, 'the block has a bar')
            yield* paths.shoot(page, `ghostty/${viewport.name}-01-${splitHere ? 'split-closed' : 'before-main'}.png`)
            assert.deepStrictEqual(
              bar.items.filter(item => item.cut).map(item => item.words),
              [],
              'every press of the bar stays inside the frame',
            )
            assert.isTrue(bar.page, 'the bar does not push the page sideways')
            if (viewport.touch === true) {
              for (const item of bar.items) assert.isAtLeast(Math.min(item.width, item.height), 44, `${item.words} is a 44 px target`)
              assert.isBelow(bar.languageLines, 22, 'the language label stays on one line')
            }
            yield* Effect.promise(() => page.close())
          }
          assert.deepStrictEqual(pageErrors, [])
        }),
      150_000,
    )

    it.effect(
      'leads with Copy and opens Run in terminal from its chevron, at 1280 and 390 px',
      () =>
        Effect.gen(function* () {
          const { paths, open, pageErrors } = yield* openSession(JSON.stringify([...turns, ...turns]), { devArgs: ['--default-model', 'scripted/default'] })
          for (const viewport of viewports) {
            const page = yield* open(viewport)
            yield* shown(page)
            // One split: Copy leads, its own press; the chevron that opens the block's commands follows it.
            yield* seeAttached(page, chevron)
            assert.isTrue(yield* hasSplit(page), 'the bar is one split: Copy and the chevron that opens its commands')
            assert.isTrue(
              yield* Effect.promise(() =>
                page.evaluate(
                  ([copySelector, chevronSelector]) => {
                    const leading = document.querySelector(copySelector)
                    const trailing = document.querySelector(chevronSelector)
                    if (leading === null || trailing === null) return false

                    return (leading.compareDocumentPosition(trailing) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0
                  },
                  [copy, chevron] as const,
                ),
              ),
              'Copy leads and the chevron follows it',
            )
            // The menu, by keys: Enter opens it on the first command, Escape closes it and gives the focus back to the chevron.
            yield* Effect.promise(() => page.locator(chevron).focus())
            yield* Effect.promise(() => page.keyboard.press('Enter'))
            yield* seeAttached(page, menu)
            const rows = yield* Effect.promise(() =>
              page.evaluate(menuSelector => [...document.querySelectorAll(`${menuSelector} [data-menu-item]`)].map(row => row.textContent ?? ''), menu),
            )
            assert.deepStrictEqual(rows, ['Run in terminal', 'Run in a new terminal'], 'the block’s own command opens from the chevron')
            assert.include(yield* highlighted(page), 'Run in terminal', 'the menu opens on the first command')
            // The row keeps the icon main's button had: `Run in terminal` is not words alone.
            assert.isTrue(
              yield* Effect.promise(() =>
                page.evaluate(menuSelector => document.querySelector(`${menuSelector} [data-menu-item]`)?.querySelector('span') !== null, menu),
              ),
              'the row keeps its icon',
            )
            yield* Effect.promise(() => page.keyboard.press('Escape'))
            const stillOpen = yield* Effect.promise(() => page.evaluate(menuSelector => document.querySelector(`${menuSelector}[data-open]`) !== null, menu))
            assert.isFalse(stillOpen, 'Escape closes the menu')
            // The focus comes back to the chevron that opened it, on the frame the closing runs after.
            const restored = yield* Effect.promise(() =>
              page
                .waitForFunction(chevronSelector => document.activeElement === document.querySelector(chevronSelector), chevron, { timeout: 5000 })
                .then(() => true)
                .catch(() => false),
            )
            assert.isTrue(restored, 'and gives the focus back to the chevron')
            // The open menu for the picture: the commands this machine really offers, kept inside the window.
            yield* Effect.promise(() => page.locator(chevron).focus())
            yield* Effect.promise(() => page.keyboard.press('Enter'))
            yield* seeAttached(page, menu)
            const drawn = yield* Effect.promise(() =>
              page.evaluate(menuSelector => {
                const popup = document.querySelector(menuSelector)
                if (popup === null) return null
                const rect = popup.getBoundingClientRect()

                return {
                  inside: rect.left >= 0 && rect.top >= 0 && rect.right <= globalThis.innerWidth && rect.bottom <= globalThis.innerHeight,
                  rows: [...popup.querySelectorAll('[data-menu-item]')].map(row => row.textContent ?? ''),
                }
              }, menu),
            )
            assert.isNotNull(drawn, 'the menu is drawn')
            assert.deepStrictEqual(drawn.rows, ['Run in terminal', 'Run in a new terminal'], 'the chevron holds the block’s commands')
            assert.isTrue(drawn.inside, 'the menu stays inside the window')
            yield* paths.shoot(page, `ghostty/${viewport.name}-02-split-open.png`)
            yield* Effect.promise(() => page.close())
          }
          assert.deepStrictEqual(pageErrors, [])
        }),
      150_000,
    )
  })
})
