import { assert, describe, it } from '@effect/vitest'
import type { Page } from '@playwright/test'
import { pageTools, type ToolAnswer } from '@maocode/webmcp/driver'
import { Effect, Schema } from 'effect'
import { click, fill, openSession, platform, press, pressKey, seeAttached, seeText, type Viewport, webmcpBrowser } from './dev-session.ts'

/**
 * The workbench in the real app: thread tabs per thread with live titles, a plugin's panel kind opened twice with
 * independent state, drag to split, keyboard maximize and float, a plugin slot item in the sidebar footer, a
 * built-in plugin's sandboxed settings section (members), and the phone's one-panel switcher. The plugins are the
 * guide's scratchpad example (docs/guide/hello-panel) and the members built-in: apps/web has no code for either.
 * `MAOCODE_SCREENSHOTS=1` writes `artifacts/workbench/<viewport>-NN-<step>.png`.
 */
const turns = [{ text: ['Noted.'] }]

const variants: ReadonlyArray<Viewport> = [
  { name: 'desktop-light', width: 1280, height: 800, colorScheme: 'light' },
  { name: 'desktop-dark', width: 1280, height: 800, colorScheme: 'dark' },
  { name: 'phone-light', width: 390, height: 844, colorScheme: 'light' },
  { name: 'phone-dark', width: 390, height: 844, colorScheme: 'dark' },
]

const isPhone = (viewport: Viewport) => viewport.width < 768
const plugin = new URL('../../../docs/guide/hello-panel/src/plugin.ts', import.meta.url).pathname

const box = (page: Page, selector: string) =>
  Effect.promise(async () => {
    const found = await page.locator(selector).first().boundingBox()
    if (found === null) throw new Error(`${selector} is not drawn`)
    return found
  })

const drag = (page: Page, from: { x: number; y: number }, to: { x: number; y: number }, during: string) =>
  Effect.promise(async () => {
    await page.mouse.move(from.x, from.y)
    await page.mouse.down()
    await page.mouse.move(from.x + 8, from.y + 8, { steps: 4 })
    await page.mouse.move(to.x, to.y, { steps: 12 })
    await page.locator(during).waitFor()
    await page.mouse.up()
    await page.locator('[data-wb-root][data-gesture="idle"]').waitFor()
  })

const count = (page: Page, selector: string) => Effect.promise(() => page.locator(selector).count())

const OpenedPanels = Schema.Struct({
  layout: Schema.Struct({
    groups: Schema.Array(Schema.Struct({ id: Schema.String, panels: Schema.Array(Schema.Struct({ id: Schema.String, kind: Schema.String })) })),
  }),
})
const groupsOf = (answer: ToolAnswer) => Schema.decodeUnknownSync(OpenedPanels)(answer.structuredContent).layout.groups
const panelsOf = (answer: ToolAnswer, kind: string) =>
  groupsOf(answer)
    .flatMap(group => group.panels)
    .filter(panel => panel.kind === kind)
    .map(panel => panel.id)

/**
 * Opens a kind through the page's `page.layout.open` tool (WebMCP, as an agent would; the group menu's click path is
 * covered by live-tabs, layout-store and phone-tabs) and waits until the new instance's body is drawn.
 */
const openKind = (page: Page, kind: string) =>
  Effect.gen(function* () {
    const tools = pageTools(page)
    yield* Effect.promise(() => tools.ready(['page.state', 'page.layout.open']))
    const state = yield* Effect.promise(() => tools.call('page.state'))
    const before = panelsOf(state, kind)
    // Into the group holding the thread, as that group's menu did (the focused group may be a side dock).
    const main = groupsOf(state).find(group => group.panels.some(panel => panel.kind === 'thread'))
    const to = main === undefined ? {} : { to: { _tag: 'Center', group: main.id } }
    const after = panelsOf(yield* Effect.promise(() => tools.call('page.layout.open', { kind, ...to })), kind)
    const id = after.find(candidate => !before.includes(candidate))
    assert.isDefined(id, `page.layout.open made a new ${kind} panel`)
    yield* Effect.promise(() => page.locator(`[data-wb-body="${id ?? ''}"] [data-scratchpad]`).waitFor())
  })

describe('workbench: panels, plugin UI and slots in the real app', () => {
  it.layer(platform, { excludeTestServices: true })(it => {
    it.effect(
      'tabs threads, opens a plugin panel twice, splits, maximizes, floats, draws plugin slots and settings sections',
      () =>
        Effect.gen(function* () {
          const { paths, open, pageErrors } = yield* openSession(JSON.stringify(variants.flatMap(() => turns)), {
            env: { MAOCODE_WEB_PLUGINS: plugin, MAOCODE_WEB_ENABLE: 'members' },
            browserArgs: webmcpBrowser,
          })
          for (const viewport of variants) {
            const page = yield* open(viewport)
            const shoot = (name: string) => paths.shoot(page, `workbench/${viewport.name}-${name}.png`)
            yield* seeAttached(page, '#thread-view [data-wb-root]:not([data-wb-loading])')

            // A thread's tab follows its title.
            yield* fill(page, '#message-draft', `Alpha ${viewport.name}`)
            yield* press(page, '#message-draft', 'Enter')
            yield* seeText(page, '#messages', 'Noted.')
            if (!isPhone(viewport)) yield* seeText(page, '[data-wb-tab]', `Alpha ${viewport.name}`)

            // The plugin's statusbar item sits in the sidebar footer, with its own state.
            if (isPhone(viewport)) yield* click(page, 'button', 'Threads')
            yield* Effect.promise(() => page.locator('[data-scratchpad-status]').click())
            yield* seeAttached(page, '[data-scratchpad-status="pinned"]')
            if (isPhone(viewport)) yield* pressKey(page, 'Escape')

            // Two instances of the plugin's panel kind, each with its own text.
            if (!isPhone(viewport)) {
              yield* openKind(page, 'scratchpad.note')
              yield* fill(page, '[data-scratchpad]', 'first pad')
              yield* openKind(page, 'scratchpad.note')
              yield* fill(page, '[data-scratchpad]', 'second pad')
              yield* shoot('01-two-scratchpads')

              // Drag the second pad's tab onto the right edge of the group: a split, both texts kept.
              const tabs = page.locator('[data-wb-tab]')
              const last = yield* Effect.promise(() => tabs.last().boundingBox())
              const group = yield* box(page, '[data-wb-group]')
              assert.isNotNull(last)
              if (last === null) return
              yield* drag(
                page,
                { x: last.x + last.width / 2, y: last.y + last.height / 2 },
                { x: group.x + group.width - 30, y: group.y + group.height / 2 },
                '[data-wb-overlay="right"]',
              )
              assert.strictEqual(yield* count(page, '[data-wb-group]'), 2, 'the drop split the group')
              const texts = yield* Effect.promise(() =>
                page.locator('[data-scratchpad]').evaluateAll(nodes => nodes.map(node => (node instanceof HTMLTextAreaElement ? node.value : ''))),
              )
              assert.deepStrictEqual([...texts].sort(), ['first pad', 'second pad'], 'each pad keeps its own text in its own group')
              yield* shoot('02-split')

              // Keyboard: maximize and restore the focused group, then float and dock it.
              yield* Effect.promise(() => page.locator('[data-wb-tab][aria-selected="true"]').last().focus())
              yield* pressKey(page, 'Control+Alt+Enter')
              yield* seeAttached(page, '[data-wb-group][data-maximized]')
              yield* shoot('03-maximized')
              yield* pressKey(page, 'Control+Alt+Enter')
              yield* Effect.promise(() => page.locator('[data-wb-group][data-maximized]').waitFor({ state: 'detached' }))
              yield* pressKey(page, 'Control+Alt+f')
              yield* seeAttached(page, '[data-wb-group][data-wb-floating]')
              yield* shoot('04-floating')
              yield* pressKey(page, 'Control+Alt+f')
              yield* Effect.promise(() => page.locator('[data-wb-group][data-wb-floating]').waitFor({ state: 'detached' }))

              // The arrangement and the pads' texts come back after a reload.
              yield* Effect.promise(() => page.locator('[data-wb-root][data-wb-saved="true"]').waitFor())
              yield* Effect.promise(() => page.reload())
              yield* seeAttached(page, '#thread-view [data-wb-root]:not([data-wb-loading])')
              yield* Effect.promise(() => page.locator('[data-wb-group]').nth(1).waitFor())
              yield* Effect.promise(() => page.locator('[data-scratchpad]').nth(1).waitFor())
              const restored = yield* Effect.promise(() =>
                page.locator('[data-scratchpad]').evaluateAll(nodes => nodes.map(node => (node instanceof HTMLTextAreaElement ? node.value : ''))),
              )
              assert.deepStrictEqual([...restored].sort(), ['first pad', 'second pad'], 'both texts restored')
            } else {
              // Phone: one panel at a time; the switcher lists every open panel.
              yield* seeAttached(page, '[data-wb-root][data-phone]')
              yield* shoot('01-phone-thread')
            }

            // A built-in plugin's settings section (members ships a sandboxed page): its own tab in Settings.
            if (isPhone(viewport)) yield* click(page, 'button', 'Threads')
            yield* click(page, 'button', 'Settings')
            yield* seeAttached(page, '#config')
            yield* click(page, 'tab', 'Members')
            yield* seeAttached(page, '[data-settings-section="members.settings"] iframe[data-wb-frame]')
            yield* Effect.promise(() =>
              page.frameLocator('[data-settings-section="members.settings"] iframe').locator('body *').first().waitFor({ state: 'attached' }),
            )
            // The sandboxed page received the app's tokens with mao.init, in this scheme, and draws with them.
            const token = (name: string) => `getComputedStyle(document.documentElement).getPropertyValue('${name}').trim()`
            const pageFg = yield* Effect.promise(() => page.evaluate(token('--mao-color-fg')))
            const frameRoot = page.frameLocator('[data-settings-section="members.settings"] iframe').locator('html')
            yield* Effect.promise(() =>
              frameRoot
                .and(page.frameLocator('[data-settings-section="members.settings"] iframe').locator('html[style*="--mao-color-fg"]'))
                .waitFor({ state: 'attached' }),
            )
            const frameFg = yield* Effect.promise(() => frameRoot.evaluate(root => getComputedStyle(root).getPropertyValue('--mao-color-fg').trim()))
            assert.notStrictEqual(pageFg, '', 'the page declares --mao-color-fg')
            assert.strictEqual(frameFg, pageFg, `the frame's --mao-color-fg follows the page (${viewport.name})`)
            const frameText = yield* Effect.promise(() => frameRoot.evaluate(root => getComputedStyle(root).color))
            const pageText = yield* Effect.promise(() => page.evaluate(() => getComputedStyle(document.body).color))
            assert.strictEqual(frameText, pageText, 'the frame draws its text in the app color')
            yield* shoot('05-members-settings')
            yield* pressKey(page, 'Escape')
            yield* Effect.promise(() => page.close())
          }
          assert.deepStrictEqual(pageErrors, [], 'no page errors')
        }),
      // Justified: one dev process, one Chromium, four pages with a reload and a drag each.
      120_000,
    )
  })
})
