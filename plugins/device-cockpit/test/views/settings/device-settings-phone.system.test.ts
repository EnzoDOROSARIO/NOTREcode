import { assert, describe, it } from '@effect/vitest'
import { Effect } from 'effect'
import { desktop, openSession, openSettings, phone, platform, settingsTab } from '@notrecode/web-plugin/testing'

interface Box {
  readonly left: number
  readonly top: number
  readonly right: number
  readonly bottom: number
}

const overlaps = (a: Box, b: Box) => a.left < b.right && b.left < a.right && a.top < b.bottom && b.top < a.bottom

/**
 * The two Device Cockpit rows whose description holds a version: each description, its versions with the area a finger
 * presses (the word grown by its `::after`), and the row's switch with its own pressed area.
 */
/** The browser page the session opens, as the shared helpers take it. */
type Page = Parameters<typeof openSettings>[0]

const measure = (page: Page) =>
  page.evaluate(() => {
    const box = (rect: DOMRect) => ({ left: rect.left, top: rect.top, right: rect.right, bottom: rect.bottom })
    const px = (value: string) => (value.endsWith('px') ? Number.parseFloat(value) : 0)
    return ['use-devices', 'agent-access'].map(row => {
      const host = document.querySelector(`[data-setting-row="${row}"]`)
      if (host === null) throw new Error(`the ${row} row is not drawn`)
      const toggle = host.querySelector('[role="switch"]')
      if (toggle === null) throw new Error(`the ${row} row has no switch`)
      const descriptions = [...host.querySelectorAll('p')]
        .filter(p => p.querySelector('[data-tool-version]') !== null)
        .map(p => {
          const lineHeight = Number.parseFloat(getComputedStyle(p).lineHeight)
          return { height: p.getBoundingClientRect().height, lineHeight }
        })
      const versions = [...host.querySelectorAll<HTMLElement>('[data-tool-version]')].map(link => {
        const word = link.getBoundingClientRect()
        const after = getComputedStyle(link, '::after')
        const drawn = after.content !== 'none' && after.content !== 'normal' && after.position === 'absolute'
        const area = drawn
          ? { left: word.left + px(after.left), top: word.top + px(after.top), right: word.right - px(after.right), bottom: word.bottom - px(after.bottom) }
          : box(word)
        return { tool: link.dataset.toolVersion ?? '', word: box(word), area, minHeight: getComputedStyle(link).minHeight }
      })
      return { row, checked: toggle.getAttribute('aria-checked'), toggle: box(toggle.getBoundingClientRect()), descriptions, versions }
    })
  })

describe('Device Cockpit settings', () => {
  it.layer(platform, { excludeTestServices: true })(it => {
    it.effect(
      'a version in a description keeps the line height on a phone, and a tap on it opens its details without flipping the switch',
      () =>
        Effect.gen(function* () {
          const { paths, open } = yield* openSession('[]', { env: { NOTRECODE_WEB_ENABLE: 'device-cockpit' } })
          for (const viewport of [desktop, phone]) {
            const page = yield* open(viewport)
            yield* openSettings(page, viewport)
            yield* settingsTab(page, 'Devices')
            yield* Effect.promise(() => page.locator('[data-setting-row="use-devices"] [data-tool-version="hub"]').waitFor({ timeout: 15_000 }))
            yield* paths.shoot(page, `device-settings/devices-${viewport.name}.png`)
            if (viewport.touch !== true) continue
            const rows = yield* Effect.promise(() => measure(page))
            const versions = rows.flatMap(row => row.versions)
            console.log(
              'touch areas',
              JSON.stringify(versions.map(v => ({ tool: v.tool, width: v.area.right - v.area.left, height: v.area.bottom - v.area.top }))),
            )
            for (const row of rows) {
              // No gap between lines: the Settings sheet grew each version to 44 px, which pushed its line apart.
              for (const description of row.descriptions) {
                const lines = description.height / description.lineHeight
                assert.closeTo(lines, Math.round(lines), 0.1, `${row.row}: a description is whole lines of its line height`)
              }
              for (const version of row.versions) {
                assert.strictEqual(version.minHeight, '0px', `${version.tool}: no tap minimum on the word itself`)
                assert.isAtLeast(Math.round(version.area.right - version.area.left), 44, `${version.tool}: a tap-wide touch area`)
                assert.isAtLeast(Math.round(version.area.bottom - version.area.top), 44, `${version.tool}: a tap-tall touch area`)
                assert.isFalse(overlaps(version.area, row.toggle), `${version.tool}: its touch area leaves the switch alone`)
              }
            }
            for (const [index, a] of versions.entries())
              for (const b of versions.slice(index + 1)) assert.isFalse(overlaps(a.area, b.area), `${a.tool} and ${b.tool}: touch areas apart`)
            // A tap at the edge of the touch area, off the word: the details open and the switch stays as it was.
            for (const version of versions) {
              const x = (version.word.left + version.word.right) / 2
              const y = version.area.bottom - 2
              yield* Effect.promise(() => page.touchscreen.tap(x, y))
              yield* Effect.promise(() =>
                page.locator(`[data-tool-version="${version.tool}"][aria-expanded="true"]`).waitFor({ state: 'attached', timeout: 5_000 }),
              )
              const after = yield* Effect.promise(() => measure(page))
              assert.deepStrictEqual(
                after.map(row => row.checked),
                rows.map(row => row.checked),
                `a tap on ${version.tool} leaves both switches as they were`,
              )
              yield* Effect.promise(() => page.touchscreen.tap(x, (version.word.top + version.word.bottom) / 2))
              yield* Effect.promise(() =>
                page.locator(`[data-tool-version="${version.tool}"][aria-expanded="false"]`).waitFor({ state: 'attached', timeout: 5_000 }),
              )
            }
          }
        }).pipe(Effect.scoped),
      // Boots the dev server and Chromium once for both screens.
      120_000,
    )
  })
})
