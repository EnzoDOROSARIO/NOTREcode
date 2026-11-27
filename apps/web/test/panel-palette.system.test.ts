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
    const button = slot.locator('[data-wb-slot-item="palette-proof.4"] button')
    assert.strictEqual(yield* Effect.promise(() => button.getAttribute('data-scratchpad-status')), 'free')
    yield* Effect.promise(() => button.click())
    // Inside a slot item, one action redraws the whole slot, so `press(Enter)` / `click()` flag Playwright's retry of a
    // detached node: a plain `click()` plus `waitFor` polls until the redrawn button holds the new state.
    yield* Effect.promise(() => slot.locator('[data-wb-slot-item="palette-proof.4"] [data-scratchpad-status="pinned"]').waitFor({ timeout: 5_000 }))
    // Closing and reopening the overflow draws the same instance again: its State is the layout's, not the menu's.
    yield* Effect.promise(() => toggle.press('Enter'))
    yield* Effect.promise(() => expect(slot.locator(`${ids} button:visible`)).toHaveCount(3))
    yield* Effect.promise(() => toggle.press('Enter'))
    yield* Effect.promise(() => expect(slot.locator('[data-wb-slot-item="palette-proof.4"] [data-scratchpad-status="pinned"]')).toHaveCount(1))
    return { toggle, button }
  })

describe('web: contributed panel discovery and shell slot budgets', () => {
  it.layer(platform, { excludeTestServices: true })(it => {
    it.effect(
      'opens registered panels by keyboard and keeps excess header and status actions behind overflow at desktop and phone widths',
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
            yield* Effect.promise(() => expect(page.locator(note)).toHaveValue('First scratchpad'))

            const thread = page.getByRole('tab', { name: `Hello (${viewport.name})`, exact: false })
            yield* Effect.promise(() => thread.press('Enter'))
            const header = yield* checkOverflow(page, 'thread.header.actions')
            if (viewport.touch) {
              const bounds = yield* Effect.promise(() => header.toggle.boundingBox())
              assert.isAtLeast(bounds?.width ?? 0, 44)
              assert.isAtLeast(bounds?.height ?? 0, 44)
            }
            yield* shoot('02-header-overflow')
            yield* Effect.promise(() => header.toggle.press('Escape'))
            yield* Effect.promise(() => expect(page.locator(`[data-wb-slot="thread.header.actions"] ${overflow}`)).toHaveAttribute('aria-expanded', 'false'))
            yield* openThreads(page, viewport)
            const status = yield* checkOverflow(page, 'statusbar.items')
            yield* shoot('03-status-overflow')
            yield* Effect.promise(() => status.toggle.press('Escape'))
            yield* Effect.promise(() => expect(page.locator(`[data-wb-slot="statusbar.items"] ${overflow}`)).toHaveAttribute('aria-expanded', 'false'))
            yield* Effect.promise(() => page.close())
          }
          assert.deepStrictEqual(pageErrors, [])
        }).pipe(Effect.scoped),
      90_000,
    )
  })
})
