import { assert, describe, it } from '@effect/vitest'
import type { Page } from '@playwright/test'
import { Effect } from 'effect'
import { centerGroup, openSession, platform, pressKey, type Viewport } from './dev-session.ts'

/**
 * Layouts persist through the kernel (`docklayout.*`), per device, not in `localStorage`: a split survives a reload with
 * no layout in the browser's storage; another browser profile (another device) starts from the default; a preset saved
 * from the group menu restores the arrangement after a reset; a layout an older build left in `localStorage` is read
 * once and moved to the kernel.
 */
const desktop: Viewport = { name: 'desktop-light', width: 1280, height: 800, colorScheme: 'light' }

const ready = (page: Page) => Effect.promise(() => page.locator('#thread-view [data-wb-root]:not([data-wb-loading])').waitFor({ timeout: 0 }))
const groups = (page: Page) => Effect.promise(() => page.locator(centerGroup).count())
const saved = (page: Page) => Effect.promise(() => page.locator('[data-wb-root][data-wb-saved="true"]').waitFor({ timeout: 0 }))
const stored = (page: Page, key: string) => Effect.promise(() => page.evaluate(name => globalThis.localStorage.getItem(name), key))

const legacy = JSON.stringify({
  version: 2,
  layout: {
    root: {
      _tag: 'Branch',
      orientation: 'row',
      children: [
        { size: 0.5, node: { _tag: 'Leaf', group: 'g1' } },
        { size: 0.5, node: { _tag: 'Leaf', group: 'g2' } },
      ],
    },
    groups: { g1: { id: 'g1', panels: ['p1'], active: 'p1' }, g2: { id: 'g2', panels: ['p2'], active: 'p2' } },
    panels: { p1: { id: 'p1', kind: 'thread', params: { threadId: '' } }, p2: { id: 'p2', kind: 'usage', params: {} } },
    floating: [],
    active: 'g1',
    maximized: null,
    seq: 3,
  },
  states: {},
})

describe('layouts in the kernel', () => {
  it.layer(platform, { excludeTestServices: true })(it => {
    it.effect(
      'saves per device through docklayout.*, restores presets, and moves a browser-saved layout to the kernel',
      () =>
        Effect.gen(function* () {
          const { paths, open, pageErrors } = yield* openSession(JSON.stringify([]))
          const page = yield* open(desktop)
          yield* ready(page)
          assert.strictEqual(yield* groups(page), 1, 'the default arrangement')

          // Split, wait for the save, reload: the arrangement comes back from the kernel, nothing is in localStorage.
          yield* Effect.promise(() => page.locator(`${centerGroup} [data-wb-menu]`).first().click())
          yield* Effect.promise(() => page.locator('[data-wb-open-kind="thread"]').first().click())
          yield* Effect.promise(() => page.locator(`${centerGroup} [data-wb-tab]`).nth(1).waitFor())
          yield* pressKey(page, 'Control+Alt+\\')
          yield* Effect.promise(() => page.locator(centerGroup).nth(1).waitFor())
          yield* saved(page)
          assert.isNull(yield* stored(page, 'maocode.layout'), 'no layout in the browser')
          const device = yield* stored(page, 'maocode.device')
          assert.match(device ?? '', /^web-/, 'a device id per browser profile')
          yield* Effect.promise(() => page.reload())
          yield* ready(page)
          yield* Effect.promise(() => page.locator(centerGroup).nth(1).waitFor())
          assert.strictEqual(yield* groups(page), 2, 'restored from docklayout.get')

          // A preset: save the split under a name, reset to the default, apply the preset.
          yield* Effect.promise(() => page.locator(`${centerGroup} [data-wb-menu]`).first().click())
          yield* Effect.promise(() => page.locator('[data-wb-preset-name]').fill('Side by side'))
          yield* paths.shoot(page, 'workbench/desktop-light-07-preset-menu.png')
          yield* Effect.promise(() => page.locator('[data-wb-preset-save]').click())
          yield* Effect.promise(() => page.locator(`${centerGroup} [data-wb-menu]`).first().click())
          yield* Effect.promise(() => page.locator('[data-wb-preset="Side by side"]').waitFor())
          yield* Effect.promise(() => page.locator('[data-wb-reset]').click())
          yield* Effect.promise(() => page.locator(centerGroup).nth(1).waitFor({ state: 'detached' }))
          assert.strictEqual(yield* groups(page), 1, 'reset to the default')
          yield* Effect.promise(() => page.locator(`${centerGroup} [data-wb-menu]`).first().click())
          yield* Effect.promise(() => page.locator('[data-wb-preset="Side by side"]').click())
          yield* Effect.promise(() => page.locator(centerGroup).nth(1).waitFor())
          assert.strictEqual(yield* groups(page), 2, 'the preset restored the split')
          yield* Effect.promise(() => page.close())

          // Another browser profile is another device: the default layout, the user's presets still listed.
          const other = yield* open(desktop)
          yield* ready(other)
          assert.strictEqual(yield* groups(other), 1, 'a new device starts from the default')
          yield* Effect.promise(() => other.locator(`${centerGroup} [data-wb-menu]`).first().click())
          yield* Effect.promise(() => other.locator('[data-wb-preset="Side by side"]').waitFor())
          yield* Effect.promise(() => other.close())

          // A layout an older build saved in localStorage is read once, then lives in the kernel.
          const migrated = yield* open(desktop)
          yield* Effect.promise(() => migrated.evaluate(text => globalThis.localStorage.setItem('maocode.layout', text), legacy))
          yield* Effect.promise(() => migrated.reload())
          yield* ready(migrated)
          yield* Effect.promise(() => migrated.locator(centerGroup).nth(1).waitFor())
          yield* Effect.promise(() => migrated.locator(`${centerGroup} [data-wb-tab]`).first().focus())
          yield* pressKey(migrated, 'Control+Alt+Enter')
          yield* Effect.promise(() => migrated.locator(`${centerGroup}[data-maximized]`).waitFor())
          // The next save goes to the kernel and drops the browser copy.
          yield* Effect.promise(() => migrated.waitForFunction(() => globalThis.localStorage.getItem('maocode.layout') === null, undefined, { timeout: 0 }))
          yield* Effect.promise(() => migrated.close())
          assert.deepStrictEqual(pageErrors, [], 'no page errors')
        }),
      // Justified: one dev process and Chromium, three pages and two reloads.
      90_000,
    )
  })
})
