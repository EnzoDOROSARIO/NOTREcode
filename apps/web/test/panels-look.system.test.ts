import { assert, describe, it } from '@effect/vitest'
import type { Page } from '@playwright/test'
import { Effect, FileSystem, Schema } from 'effect'
import { fill, notreCli, openSession, pageCaller, platform, pressKey, seeAttached, type Viewport } from '@notrecode/web-testing'
import { createRegistry } from '@notrecode/docklayout/ui/body'
import { ShellLayout, type ShellRegistry } from '../src/web/shell/shell-layout.ts'

/**
 * One look for every panel (owner round 9: "revisit them all and unify the UX/UI"): every view the new tab's launcher
 * offers opens from it and, unless its kind declares its own top (`header: 'own'`), draws the shared panel page — its
 * header (`data-panel-header`) at the top, inset from the pane's edge. `NOTRECODE_SCREENSHOTS=1` keeps one desktop screenshot per view under `artifacts/panels-look/`, and a phone
 * one for the views the owner named.
 */
const desktop: Viewport = { name: 'desktop', width: 1280, height: 800, colorScheme: 'light' }
const phone: Viewport = { name: 'phone', width: 390, height: 844, colorScheme: 'light', touch: true }
const modKey = globalThis.process?.platform === 'darwin' ? 'Meta' : 'Control'

/** The views the owner's round-9 screenshots showed, kept as phone screenshots too. */
const phoneKinds = ['access-requests', 'server-clients.clients', 'compositions', 'processes', 'prompts']

const Contributions = Schema.Array(Schema.Struct({ _tag: Schema.String, id: Schema.optionalKey(Schema.String), header: Schema.optionalKey(Schema.String) }))

/** The views that say they draw their own top (`PanelKind.header`): the plugins' as the page reads them, and the shell's own kinds. */
const ownTop = (page: Page) =>
  Effect.gen(function* () {
    const call = yield* pageCaller(page)
    const contributed = yield* Schema.decodeUnknownEffect(Contributions)((yield* call('ui.contributions', {})).body)
    const plugins = contributed.flatMap(entry => (entry._tag === 'PanelKind' && entry.header === 'own' && entry.id !== undefined ? [entry.id] : []))
    const registry: ShellRegistry = createRegistry()
    ShellLayout.registerKinds(registry)
    const shell = registry.kinds().flatMap(kind => (kind.header === 'own' ? [kind.id] : []))

    return new Set([...plugins, ...shell])
  })

const Plugins = Schema.Array(Schema.Struct({ id: Schema.String, status: Schema.String }))

/** The plugins a fresh installation leaves off: the session turns every one on, so the launcher lists every view. */
const pluginsOffByDefault = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem
  const home = yield* fs.makeTempDirectoryScoped({ prefix: 'notrecode-panels-look-' })
  const listed = Schema.decodeUnknownSync(Schema.fromJsonString(Plugins))(yield* notreCli(home, ['plugins', 'list', '--json']))

  return listed.flatMap(plugin => (plugin.status === 'disabled' ? [plugin.id] : []))
})

const attachedWithin = (page: Page, selector: string, timeout: number) =>
  Effect.promise(() =>
    page
      .locator(selector)
      .first()
      .waitFor({ state: 'attached', timeout })
      .then(
        () => true,
        () => false,
      ),
  )

const openLauncher = (page: Page) =>
  Effect.gen(function* () {
    const selector = '#palette-list [data-value="action:panel.open:launcher"]'
    for (let attempt = 0; attempt < 3; attempt += 1) {
      if (!(yield* attachedWithin(page, '#palette-input', 5_000))) {
        yield* pressKey(page, `${modKey}+k`)
        continue
      }
      yield* fill(page, '#palette-input', 'Open New tab')
      if (yield* attachedWithin(page, selector, 20_000)) break
    }
    yield* Effect.promise(() => page.locator(selector).first().click())
    yield* Effect.promise(() => page.locator('[data-launcher-view]:visible').first().waitFor({ state: 'visible', timeout: 60_000 }))
  })

/** The view drew past its first read: nothing on screen still says it is busy. */
const settled = (page: Page) =>
  Effect.promise(() =>
    page
      // Only what is on screen: a background tab or a hidden skeleton left busy must not cost each view the full wait.
      .waitForFunction(() => [...document.querySelectorAll('[data-wb-loading], [aria-busy="true"]')].every(node => !node.checkVisibility()), undefined, {
        timeout: 15_000,
      })
      .then(
        () => undefined,
        () => undefined,
      ),
  )

/** The open view's panel headers: in the page, or in the sandboxed frame a plugin draws its view in. */
const headersIn = (page: Page) =>
  Effect.promise(async () => {
    const inPage = await page.locator('[data-panel-header]:visible').count()
    if (inPage > 0) return inPage
    const frame = page.locator('[data-wb-center] iframe:visible').first()
    if ((await frame.count()) === 0) return 0
    return frame
      .contentFrame()
      .locator('[data-panel-header]')
      .first()
      .waitFor({ state: 'attached', timeout: 10_000 })
      .then(
        () => 1,
        () => 0,
      )
  })

const openView = (options: { readonly page: Page; readonly kind: string }) =>
  Effect.gen(function* () {
    yield* openLauncher(options.page)
    yield* Effect.promise(() => options.page.locator(`[data-launcher-view="${options.kind}"]:visible`).first().click())
    // The tabs opened before keep their headers attached: only one on screen is this view's.
    yield* attachedWithin(options.page, '[data-wb-center] [data-panel-header]:visible', 10_000)
    yield* settled(options.page)
  })

describe('panels look', () => {
  it.layer(platform, { excludeTestServices: true })(it => {
    it.effect(
      'every view the launcher offers opens under one panel header',
      () =>
        Effect.gen(function* () {
          const off = yield* pluginsOffByDefault
          // `federation` is installation config rather than a built-in: the Team view needs it.
          const { paths, open } = yield* openSession('[]', { env: { NOTRECODE_WEB_ENABLE: [...off, 'federation'].join(',') } })
          const page = yield* open(desktop)
          yield* seeAttached(page, '#connection[data-status="connected"]')
          yield* openLauncher(page)
          yield* paths.shoot(page, 'panels-look/launcher-after-desktop.png')
          const kinds = yield* Effect.promise(() =>
            page.locator('[data-launcher-view]:visible').evaluateAll(buttons => buttons.map(button => button.getAttribute('data-launcher-view') ?? '')),
          )
          assert.isAbove(kinds.length, 10)
          yield* pressKey(page, 'Escape')
          const own = yield* ownTop(page)
          const missing: Array<string> = []
          for (const kind of kinds.filter(candidate => !own.has(candidate))) {
            yield* openView({ page, kind })
            yield* paths.shoot(page, `panels-look/${kind}-after-desktop.png`)
            if ((yield* headersIn(page)) === 0) missing.push(kind)
          }
          assert.deepStrictEqual(missing, [], 'every view draws the shared panel header')
          const small = yield* open(phone)
          yield* seeAttached(small, '#connection[data-status="connected"]')
          yield* openLauncher(small)
          yield* paths.shoot(small, 'panels-look/launcher-after-phone.png')
          yield* pressKey(small, 'Escape')
          for (const kind of phoneKinds.filter(candidate => kinds.includes(candidate))) {
            yield* openView({ page: small, kind })
            yield* paths.shoot(small, `panels-look/${kind}-after-phone.png`)
          }
        }).pipe(Effect.scoped),
      600_000,
    )
  })
})
