import { assert, describe, it } from '@effect/vitest'
import type { Page } from '@playwright/test'
import { Effect } from 'effect'
import { click, fill, openMenu, openSession, platform, press, pressKey, seeAttached, seeText, settingsTab, type Viewport } from './dev-session.ts'

/**
 * The redesign proof: every main view at desktop and phone, light and dark. One test per viewport, each with its own
 * dev server and Chromium, so a 2-core runner spends one walk against one budget instead of four against one. With
 * `MAOCODE_SCREENSHOTS=1` it writes `artifacts/redesign/<phase>/<viewport>-<scheme>-NN-<view>.png`, where the phase
 * is `MAOCODE_REDESIGN_PHASE` (default `after`). Without it, it still walks every view and checks the rules: no
 * horizontal pan and every visible control at least 44 px on a phone, and text contrast of at least 4.5:1 in both
 * schemes.
 */
const turns = [
  { text: ['Here is a helper:\n\n', '```ts\nexport const add = (a: number, b: number) => a + b\n```\n\n', 'It adds two numbers.'] },
  { text: ['Writing.'], toolCalls: [{ name: 'demo_write', params: { text: 'hello' } }] },
  { text: ['Saved.'] },
]

const variants: ReadonlyArray<Viewport> = [
  { name: 'desktop-light', width: 1280, height: 800, colorScheme: 'light' },
  { name: 'desktop-dark', width: 1280, height: 800, colorScheme: 'dark' },
  { name: 'phone-light', width: 390, height: 844, colorScheme: 'light' },
  { name: 'phone-dark', width: 390, height: 844, colorScheme: 'dark' },
]

const script = JSON.stringify(turns)
const phase = globalThis.process?.env.MAOCODE_REDESIGN_PHASE ?? 'after'
const isPhone = (viewport: Viewport) => viewport.width < 768
const modKey = globalThis.process?.platform === 'darwin' ? 'Meta' : 'Control'

const waitGone = (page: Page, selector: string) => Effect.promise(() => page.locator(selector).waitFor({ state: 'detached', timeout: 0 }))

/** Visible buttons, links, inputs and selects smaller than 44 px on either side, as `id or text (w×h)`. */
const smallTargets = (page: Page) =>
  Effect.promise(() =>
    page.evaluate(() =>
      [...document.querySelectorAll('button, a[href], input:not([type="hidden"]), select, textarea, [role="button"], [role="tab"]')].flatMap(element => {
        const box = element.getBoundingClientRect()
        const style = getComputedStyle(element)
        if (box.width === 0 || box.height === 0 || style.visibility === 'hidden') return []
        // A checkbox or radio sits inside a 44 px label row; the row is the target.
        if (element instanceof HTMLInputElement && (element.type === 'checkbox' || element.type === 'radio') && element.closest('label') !== null) return []
        if (box.width >= 43.5 && box.height >= 43.5) return []
        const name = element.id === '' ? (element.textContent ?? '').trim().slice(0, 24) : `#${element.id}`
        return [`${name} (${Math.round(box.width)}×${Math.round(box.height)})`]
      }),
    ),
  )

/** The page's scroll width and the elements whose right edge passes the viewport (id, part or tag). */
const overflowX = (page: Page) =>
  Effect.promise(() =>
    page.evaluate(() => {
      const clipped = (element: Element) => {
        for (let parent = element.parentElement; parent !== null && parent !== document.body; parent = parent.parentElement)
          if (getComputedStyle(parent).overflowX !== 'visible') return true
        return false
      }
      const offenders = [...document.querySelectorAll('body *')]
        .filter(element => {
          const box = element.getBoundingClientRect()
          return box.width > 0 && box.right > window.innerWidth + 0.5 && !clipped(element)
        })
        .slice(-3)
        .map(element => `${element.tagName.toLowerCase()}${element.id === '' ? '' : `#${element.id}`}[${getComputedStyle(element).position}]`)
      // What a person feels: can the page itself be panned sideways?
      window.scrollTo(10_000, window.scrollY)
      const panned = window.scrollX
      window.scrollTo(0, window.scrollY)
      return { width: window.innerWidth + panned, offenders }
    }),
  )

/**
 * Text below 4.5:1 (3:1 from 24 px, or 18.66 px bold) against the background it is painted on, as
 * `text (ratio fg on bg)`. Colors go through a canvas, so `oklch()`, `color-mix()` and alpha all resolve to sRGB;
 * translucent backgrounds are composited over their ancestors. Disabled controls are exempt (WCAG 1.4.3).
 */
const lowContrast = (page: Page) =>
  Effect.promise(() =>
    page.evaluate(async () => {
      // Colors are read once transitions settle: a tab mid-fade is not the color a person reads.
      await Promise.all(document.getAnimations().map(animation => animation.finished.catch(() => undefined)))
      const context = document.createElement('canvas').getContext('2d', { willReadFrequently: true })
      if (context === null) return ['no canvas']
      const rgba = (color: string): [number, number, number, number] => {
        context.clearRect(0, 0, 1, 1)
        context.fillStyle = '#000'
        context.fillStyle = color
        context.fillRect(0, 0, 1, 1)
        const [r = 0, g = 0, b = 0, a = 0] = context.getImageData(0, 0, 1, 1).data
        return [r, g, b, a / 255]
      }
      const over = (top: [number, number, number, number], bottom: [number, number, number]): [number, number, number] => [
        top[0] * top[3] + bottom[0] * (1 - top[3]),
        top[1] * top[3] + bottom[1] * (1 - top[3]),
        top[2] * top[3] + bottom[2] * (1 - top[3]),
      ]
      const background = (element: Element | null): [number, number, number] => {
        if (element === null) return [255, 255, 255]
        const color = rgba(getComputedStyle(element).backgroundColor)
        const below =
          color[3] >= 1
            ? ([0, 0, 0] as [number, number, number])
            : background(element.parentElement ?? (element === document.documentElement ? null : document.documentElement))
        if (element === document.documentElement && color[3] === 0) return getComputedStyle(document.body).colorScheme === 'dark' ? [0, 0, 0] : [255, 255, 255]
        return color[3] === 0 ? below : over(color, below)
      }
      const luminance = (rgb: [number, number, number]) => {
        const channel = (value: number) => {
          const c = value / 255
          return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4
        }
        return 0.2126 * channel(rgb[0]) + 0.7152 * channel(rgb[1]) + 0.0722 * channel(rgb[2])
      }
      const findings: Array<string> = []
      for (const element of document.querySelectorAll('body *')) {
        const own = [...element.childNodes].some(node => node.nodeType === Node.TEXT_NODE && (node.textContent ?? '').trim() !== '')
        if (!own) continue
        const box = element.getBoundingClientRect()
        const style = getComputedStyle(element)
        // Screen-reader-only text (1 px, clipped) is not painted.
        if (box.width < 2 || box.height < 2 || style.visibility === 'hidden' || Number(style.opacity) === 0) continue
        if (element.closest('[disabled], [aria-disabled="true"], [aria-hidden="true"]') !== null) continue
        const bg = background(element)
        const fg = over(rgba(style.color), bg)
        const [light, dark] = [luminance(fg), luminance(bg)].sort((a, b) => b - a)
        const ratio = ((light ?? 0) + 0.05) / ((dark ?? 0) + 0.05)
        const size = Number.parseFloat(style.fontSize)
        const large = size >= 24 || (size >= 18.66 && Number(style.fontWeight) >= 700)
        if (ratio < (large ? 3 : 4.5))
          findings.push(
            `${(element.textContent ?? '').trim().slice(0, 24)} (${ratio.toFixed(2)} rgb(${fg.map(Math.round).join(',')}) on rgb(${bg.map(Math.round).join(',')}))`,
          )
      }
      return findings
    }),
  )

/**
 * Tabs through the page from the top, keyboard only, and reports every stop that is not a visible, ringed control:
 * hidden or off-screen (a closed drawer that still takes focus) or without the focus ring (a 2 px outline on it or its box).
 * Returns the stops in order as `tag#id or label`, so a test can also check what is reachable.
 */
const tabWalk = (page: Page, limit: number) =>
  Effect.promise(async () => {
    await page.evaluate(() => (document.activeElement instanceof HTMLElement ? document.activeElement.blur() : undefined))
    const stops: Array<string> = []
    const problems: Array<string> = []
    for (let step = 0; step < limit; step++) {
      await page.keyboard.press('Tab')
      const stop = await page.evaluate(async () => {
        const element = document.activeElement
        // The dev-only Foldkit devtools panel ends the page's own Tab order.
        if (element === null || element === document.body || element.closest('#foldkit-devtools') !== null) return null
        await Promise.all(element.getAnimations({ subtree: false }).map(animation => animation.finished.catch(() => undefined)))
        const style = getComputedStyle(element)
        const box = element.getBoundingClientRect()
        const label = element.id === '' ? (element.getAttribute('aria-label') ?? (element.textContent ?? '').trim().slice(0, 24)) : `#${element.id}`
        const hasRing = (candidate: Element) => {
          const own = getComputedStyle(candidate)
          return own.outlineStyle !== 'none' && Number.parseFloat(own.outlineWidth) > 0
        }
        // A field inside a box (the composer) may hand its ring to the box through :focus-within.
        const ringed = hasRing(element) || (element.parentElement !== null && hasRing(element.parentElement))
        const shown =
          box.width > 0 &&
          box.height > 0 &&
          box.right > 0 &&
          box.bottom > 0 &&
          box.left < window.innerWidth &&
          box.top < window.innerHeight &&
          style.visibility !== 'hidden'
        return { name: `${element.tagName.toLowerCase()} ${label}`, ringed, shown }
      })
      if (stop === null) break
      if (stops.includes(stop.name) && stops[0] === stop.name) break
      stops.push(stop.name)
      if (!stop.shown) problems.push(`${stop.name}: focused but not visible`)
      else if (!stop.ringed) problems.push(`${stop.name}: no focus ring`)
    }
    return { stops, problems }
  })

describe('web redesign: every view, desktop and phone, light and dark', () => {
  it.layer(platform, { excludeTestServices: true })(it => {
    for (const viewport of variants) {
      it.effect(
        `walks every view, ${viewport.name}`,
        () =>
          Effect.gen(function* () {
            const { paths, open, pageErrors } = yield* openSession(script, { env: { MAOCODE_WEB_ENABLE: 'backlog' } })
            const findings: Array<string> = []

            const page = yield* open(viewport)
            const shoot = (name: string) => paths.shoot(page, `redesign/${phase}/${viewport.name}-${name}.png`)
            const openSidebar = openMenu(page, viewport)
            const checkContrast = (view: string) =>
              Effect.map(lowContrast(page), low => {
                if (low.length > 0) findings.push(`${viewport.name} ${view}: contrast under 4.5:1: ${low.join(', ')}`)
              })
            const checkPhone = (view: string) =>
              Effect.gen(function* () {
                if (!isPhone(viewport)) return
                const overflow = yield* overflowX(page)
                if (overflow.width > viewport.width)
                  findings.push(`${viewport.name} ${view}: page is ${overflow.width}px wide (${overflow.offenders.join(', ')})`)
                const small = yield* smallTargets(page)
                if (small.length > 0) findings.push(`${viewport.name} ${view}: under 44px: ${small.join(', ')}`)
              })

            yield* seeAttached(page, '#thread-view[data-empty="true"]')
            // The main area is the layout; its body loads after the first paint and draws the thread panel's tab.
            yield* seeAttached(page, '#thread-view [data-wb-root]:not([data-wb-loading])')
            // The one group fills the main area (an atom only packages/docklayout uses was once left out of the sheet).
            const widths = yield* Effect.promise(() =>
              page.evaluate(() => ({
                main: document.querySelector('[data-wb-center]')?.getBoundingClientRect().width ?? 0,
                group: document.querySelector('[data-wb-center] [data-wb-group]')?.getBoundingClientRect().width ?? 0,
              })),
            )
            if (!isPhone(viewport)) assert.isAtLeast(widths.group, widths.main - 2, 'the layout group fills the main area')
            yield* seeAttached(page, 'section#onboarding')
            yield* shoot('01-empty')
            yield* checkPhone('empty')
            yield* checkContrast('empty')

            // Keyboard only: every Tab stop is visible and ringed, and the composer and Settings are reachable.
            const walk = yield* tabWalk(page, 40)
            for (const problem of walk.problems) findings.push(`${viewport.name} keyboard: ${problem}`)
            assert.isTrue(
              walk.stops.some(stop => stop.includes('#message-draft')),
              `composer reachable by Tab: ${walk.stops.join(' → ')}`,
            )
            if (!isPhone(viewport)) {
              assert.isTrue(
                walk.stops.some(stop => stop.includes('#open-settings')),
                `Settings reachable by Tab: ${walk.stops.join(' → ')}`,
              )
              // Opening Settings by keyboard moves focus into the dialog; Escape closes it and gives focus back.
              yield* Effect.promise(() => page.locator('#open-settings').focus())
              yield* pressKey(page, 'Enter')
              yield* seeAttached(page, '#config')
              const inside = yield* Effect.promise(() =>
                page
                  .waitForFunction(() => document.activeElement?.closest('dialog, [role="dialog"]') !== null, undefined, { timeout: 3000 })
                  .then(
                    () => 'inside',
                    () =>
                      page.evaluate(
                        () =>
                          `${document.activeElement?.tagName}#${document.activeElement?.id} in ${document.querySelector('#config')?.closest('dialog, [role="dialog"]')?.tagName}`,
                      ),
                  ),
              )
              assert.strictEqual(inside, 'inside', 'focus moves into the settings dialog')
              yield* pressKey(page, 'Escape')
              yield* waitGone(page, '#config')
              const back = yield* Effect.promise(() => page.evaluate(() => document.activeElement?.id))
              assert.strictEqual(back, 'open-settings', 'focus returns to the Settings button')
            }

            yield* fill(page, '#message-draft', `Say hi (${viewport.name})`)
            yield* press(page, '#message-draft', 'Enter')
            yield* seeText(page, '#messages', 'It adds two numbers.')
            yield* shoot('02-conversation')
            yield* checkPhone('conversation')

            yield* Effect.promise(() => page.locator('#model-chip').click())
            yield* seeAttached(page, '#model-picker')
            yield* shoot('03-picker')
            yield* checkPhone('picker')
            yield* press(page, '#picker-search', 'Escape')
            yield* waitGone(page, '#model-picker')

            yield* fill(page, '#message-draft', 'Write a note')
            yield* press(page, '#message-draft', 'Enter')
            yield* seeText(page, '#approval', 'Demo write')
            yield* shoot('04-approval')
            yield* checkPhone('approval')
            yield* checkContrast('approval')
            yield* click(page, 'button', 'Approve')
            yield* seeText(page, '#messages', 'Saved.')
            yield* seeAttached(page, '#run-state[data-state="completed"]')
            yield* Effect.promise(() => page.locator('[data-part="tool-head"]', { hasText: 'Demo write' }).click())
            yield* seeText(page, '[data-part="tool-body"]', 'written')
            yield* shoot('05-tool')

            const meter = isPhone(viewport) ? '#context-meter-bar' : '#context-meter'
            yield* Effect.promise(() => page.locator(meter).click())
            yield* seeAttached(page, '#context-sheet')
            yield* shoot('06-context')
            yield* checkPhone('context')
            yield* Effect.promise(() => page.locator('#context-close').click())
            yield* waitGone(page, '#context-sheet')

            yield* Effect.promise(() => page.locator('#open-branches').first().click())
            yield* seeAttached(page, '#branch-tree')
            yield* shoot('07-branches')
            yield* checkPhone('branches')
            yield* Effect.promise(() => page.locator('#branches-close').click())
            yield* waitGone(page, '#branch-tree')

            yield* Effect.promise(() => page.locator('#wake-button').click())
            yield* seeAttached(page, '#wake-menu')
            yield* shoot('08-wake')
            yield* checkPhone('wake')
            yield* press(page, '#wake-30m', 'Escape')
            yield* waitGone(page, '#wake-menu')

            yield* pressKey(page, `${modKey}+k`)
            yield* seeAttached(page, '#palette')
            yield* fill(page, '#palette-input', 'new')
            yield* shoot('09-palette')
            yield* checkPhone('palette')
            yield* press(page, '#palette-input', 'Escape')
            yield* waitGone(page, '#palette')

            yield* openSidebar
            if (isPhone(viewport)) {
              yield* shoot('10-drawer')
              yield* checkPhone('drawer')
            }
            yield* click(page, 'button', 'Settings')
            // A phone opens Settings on its section list: General is the panel this walk screenshots and measures.
            yield* settingsTab(page, 'General')
            yield* seeAttached(page, '#config')
            yield* shoot('11-settings-general')
            yield* checkPhone('settings')
            yield* checkContrast('settings')
            for (const [tab, selector, name] of [
              ['Plugins', '#plugins', '12-settings-plugins'],
              ['Usage', '#usage', '13-settings-usage'],
              ['Traces', '#traces', '14-settings-traces'],
              ['Budgets', '#budgets', '15-settings-budgets'],
            ] as const) {
              yield* settingsTab(page, tab)
              yield* seeAttached(page, selector)
              yield* shoot(name)
            }
            yield* pressKey(page, 'Escape')
            yield* waitGone(page, '#budgets')

            yield* openSidebar
            yield* click(page, 'button', 'Board')
            yield* seeAttached(page, '#backlog')
            yield* shoot('16-backlog')
            yield* checkPhone('backlog')
            yield* checkContrast('backlog')

            // The primitives gallery: every component of DESIGN.md, no kernel connection.
            yield* Effect.promise(() => page.goto(`${new URL(page.url()).origin}/?gallery`))
            yield* seeAttached(page, '#gallery')
            yield* shoot('17-gallery')
            yield* checkPhone('gallery')
            yield* checkContrast('gallery')
            yield* Effect.promise(() => page.close())

            assert.deepStrictEqual(pageErrors, [], 'no page errors')
            if (phase === 'after') assert.deepStrictEqual(findings, [], `phone and contrast rules at ${viewport.name}`)
            else if (findings.length > 0) yield* Effect.logWarning(`phone findings before the redesign:\n${findings.join('\n')}`)
          }),
        // Justified: one dev process, one Chromium, one viewport and its seventeen views.
        90_000,
      )
    }
  })
})
