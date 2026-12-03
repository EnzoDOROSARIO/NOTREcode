import { assert, describe, it } from '@effect/vitest'
import { expect, type Page } from '@playwright/test'
import { Effect } from 'effect'
import { fill, openSession, openThreads, platform, press, seeAttached, seeText, type Viewport } from './dev-session.ts'

const viewports: ReadonlyArray<Viewport> = [
  { name: 'desktop', width: 1280, height: 800 },
  { name: 'phone', width: 390, height: 844, touch: true },
]

const fixture = `${import.meta.dirname}/fixtures/panel-palette-plugin.ts`
const note = '[data-scratchpad]'
const overflow = '[data-wb-slot-overflow]'

/**
 * The focus rings drawn inside `selector`, as one line each, leaving out the element that holds the focus: opening the
 * `⋯` overflow must not draw one anywhere else (plans/17 NF2, reported at 390 px). The preset's ring is an outline
 * (`:focus-visible` in `packages/design/src/preset.ts`); a zero-blur split shadow is the other shape a ring takes,
 * while the menu's own `popover` elevation is neither.
 */
const focusRings = (page: Page, selector: string) =>
  Effect.promise(() =>
    page.locator(selector).evaluate(root => {
      // A ring is nothing but casts: every layer of it a zero-offset, zero-blur spread. The menu's own `popover`
      // shadow carries a hairline layer beside its elevation, and an elevation is not a ring.
      const isRing = (shadow: string): boolean => {
        if (shadow === 'none') return false
        const layers = shadow.split(/,(?![^(]*\))/u).map(layer => (layer.match(/-?\d+(?:\.\d+)?px/gu) ?? []).map(Number.parseFloat))
        return layers.length > 0 && layers.every(([x, y, blur, spread]) => x === 0 && y === 0 && blur === 0 && spread !== undefined && spread > 0)
      }
      return [root, ...root.querySelectorAll('*')]
        .filter(element => element !== document.activeElement)
        .flatMap(element => {
          const style = getComputedStyle(element)
          const width = Number.parseFloat(style.outlineWidth)
          const outline =
            style.outlineStyle !== 'none' && Number.isFinite(width) && width > 0
              ? `outline ${style.outlineStyle} ${style.outlineWidth} ${style.outlineColor}`
              : ''
          const ring = isRing(style.boxShadow) ? `ring ${style.boxShadow}` : ''
          const drawn = [outline, ring].filter(part => part !== '').join(', ')
          if (drawn === '') return []
          const label = element.getAttribute('aria-label') ?? element.getAttribute('data-wb-slot-item') ?? element.className
          return [`${element.tagName.toLowerCase()}[${label}]: ${drawn}`]
        })
    }),
  )

const checkOverflow = (page: Page, name: string) =>
  Effect.gen(function* () {
    const slot = page.locator(`[data-wb-slot="${name}"]`)
    const ids = '[data-wb-slot-item^="palette-proof."]'
    const items = () =>
      slot.locator(`${ids} button:visible`).evaluateAll(nodes => nodes.map(node => node.closest('[data-wb-slot-item]')?.getAttribute('data-wb-slot-item')))
    yield* Effect.promise(() => expect(slot.locator(`${ids} button:visible`)).toHaveCount(3))
    assert.deepStrictEqual(yield* Effect.promise(items), ['palette-proof.1', 'palette-proof.2', 'palette-proof.3'])
    const toggle = slot.locator(overflow)
    yield* Effect.promise(() => toggle.press('Enter'))
    yield* Effect.promise(() => expect(slot.locator(`${ids} button:visible`)).toHaveCount(5))
    assert.deepStrictEqual(
      yield* Effect.promise(items),
      [1, 2, 3, 4, 5].map(rank => `palette-proof.${rank}`),
    )
    // The toggle keeps the focus it was pressed with, and nothing the menu draws may answer with a ring of its own.
    assert.deepStrictEqual(yield* focusRings(page, `[data-wb-slot="${name}"]`), [], 'no focus ring but on the element that holds the focus')
    const button = slot.locator('[data-wb-slot-item="palette-proof.4"] button')
    assert.strictEqual(yield* Effect.promise(() => button.getAttribute('data-scratchpad-status')), 'free')
    yield* Effect.promise(() => button.click())
    // Inside a slot item, one action redraws the whole slot, so `press(Enter)` / `click()` flag Playwright's retry of a
    // detached node: a plain `click()` plus `waitFor` polls until the redrawn button holds the new state.
    yield* Effect.promise(() => slot.locator('[data-wb-slot-item="palette-proof.4"] [data-scratchpad-status="pinned"]').waitFor({ timeout: 5_000 }))
    // Closing and reopening the overflow draws one instance of the item again, back at rest: what it shows is the
    // page's island model (`docs/guide/hello-panel/ui/status.js`), which does not outlive the body it belonged to — the
    // layout has no writer for `states` — so the pin went with the menu. One instance, not two, and not the fifth item's.
    yield* Effect.promise(() => toggle.press('Enter'))
    yield* Effect.promise(() => expect(slot.locator(`${ids} button:visible`)).toHaveCount(3))
    yield* Effect.promise(() => toggle.press('Enter'))
    yield* Effect.promise(() => expect(slot.locator('[data-wb-slot-item="palette-proof.4"] [data-scratchpad-status="free"]')).toHaveCount(1))
    return { toggle, button }
  })

describe('web: contributed panel discovery and shell slot budgets', () => {
  it.layer(platform, { excludeTestServices: true })(it => {
    it.effect(
      'opens registered panels by keyboard, keeps excess header actions behind overflow and draws every status item at desktop and phone widths',
      () =>
        Effect.gen(function* () {
          const { paths, open, pageErrors } = yield* openSession(JSON.stringify([{ text: ['Done.'] }, { text: ['Done.'] }]), {
            env: { MAOCODE_WEB_PLUGINS: fixture },
          })
          for (const viewport of viewports) {
            const page = yield* open(viewport)
            const shoot = (name: string) => paths.shoot(page, `${viewport.name}-panel-palette-${name}.png`)
            // The shell focuses the Scratchpad row once it is listed, so `Enter` in the input runs it.
            const openScratchpad = (shot?: string) =>
              Effect.gen(function* () {
                yield* Effect.promise(() => page.keyboard.press('ControlOrMeta+K'))
                yield* fill(page, '#palette-input', 'scratchpad')
                yield* Effect.promise(() =>
                  page.locator('#palette-list [data-active="true"]', { hasText: 'Open Scratchpad' }).waitFor({ state: 'visible', timeout: 5_000 }),
                )
                if (shot !== undefined) yield* shoot(shot)
                yield* press(page, '#palette-input', 'Enter')
              })
            yield* fill(page, '#message-draft', `Hello (${viewport.name})`)
            yield* press(page, '#message-draft', 'Enter')
            yield* seeText(page, '#messages', 'Done.')
            yield* openScratchpad('01-discovery')
            const notes = () => page.getByRole('tab', { name: /Scratchpad/u })
            yield* Effect.promise(() => expect(notes()).toHaveCount(1))
            yield* seeAttached(page, note)
            yield* fill(page, note, 'First scratchpad')
            yield* openScratchpad()
            yield* Effect.promise(() => expect(notes()).toHaveCount(2))
            yield* Effect.promise(() => expect(page.locator(note)).toHaveCount(1))
            yield* fill(page, note, 'Second scratchpad')
            yield* Effect.promise(() =>
              page
                .getByRole('tab', { name: /Scratchpad/ })
                .first()
                .press('Enter'),
            )
            // Back on the first pad: its own body is drawn again, and the second pad did not retarget it (two tabs, two
            // instances). The text does not come back, because a group draws its shown panel's body only
            // (`keyedBody(panel)` in packages/docklayout, one per group) and the pad's model lives in the page
            // (docs/guide/hello-panel/ui/note.js): it goes with the body it belonged to.
            yield* Effect.promise(() => expect(notes()).toHaveCount(2))
            yield* Effect.promise(() => expect(page.locator(note)).toHaveValue(''))

            const thread = page.getByRole('tab', { name: `Hello (${viewport.name})`, exact: false })
            yield* Effect.promise(() => thread.press('Enter'))
            // A wide header keeps five items inline (DSH's bar, owner round 8); a phone's keeps three behind its ⋯.
            if (viewport.width > 390) {
              yield* Effect.promise(() =>
                expect(page.locator('[data-wb-slot="thread.header.actions"] [data-wb-slot-item^="palette-proof."] button:visible')).toHaveCount(5),
              )
              yield* shoot('02-header-inline')
            } else {
              const header = yield* checkOverflow(page, 'thread.header.actions')
              const bounds = yield* Effect.promise(() => header.toggle.boundingBox())
              assert.isAtLeast(bounds?.width ?? 0, 44)
              assert.isAtLeast(bounds?.height ?? 0, 44)
              yield* shoot('02-header-overflow')
              yield* Effect.promise(() => header.toggle.press('Escape'))
              yield* Effect.promise(() => expect(page.locator(`[data-wb-slot="thread.header.actions"] ${overflow}`)).toHaveAttribute('aria-expanded', 'false'))
            }
            yield* openThreads(page, viewport)
            // The status row draws every item and wraps: a `⋯` there folded chips that draw nothing at rest (owner round 9).
            const status = page.locator('[data-wb-slot="statusbar.items"]')
            yield* Effect.promise(() => expect(status.locator('[data-wb-slot-item^="palette-proof."] button:visible')).toHaveCount(5))
            yield* Effect.promise(() => expect(status.locator(overflow)).toHaveCount(0))
            yield* shoot('03-status-inline')
            yield* Effect.promise(() => page.close())
          }
          assert.deepStrictEqual(pageErrors, [])
        }).pipe(Effect.scoped),
      90_000,
    )
  })
})
