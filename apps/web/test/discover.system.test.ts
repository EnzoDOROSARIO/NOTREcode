import { assert, describe, it } from '@effect/vitest'
import type { Page } from '@playwright/test'
import { Effect, Schema } from 'effect'
import { paletteRow, platform, pressKey, seeVisible, type Viewport } from '@notrecode/web-testing'
import { liveTimeout } from '@notrecode/web-testing/live'
import { openLiveSession } from './fixtures/live-app.ts'

/**
 * Discover, on the real app: reached from the palette, its list read from the installation's own `plugins.list`, its
 * one switch writing through `plugins.disable`/`plugins.enable`, and the catalog it does not carry said out loud rather
 * than filled with invented prose. The refusal a switch answers with is a real one: switching off a built-in that other
 * loaded plugins require, where the operation names the dependents. Desktop 1280 and phone 390, whose
 * boxes and the card's own press `menu-boxes` checks; screenshots with `NOTRECODE_SCREENSHOTS=1`.
 */

const viewports: ReadonlyArray<Viewport> = [
  { name: 'desktop', width: 1280, height: 800 },
  { name: 'phone', width: 390, height: 844, touch: true },
]

/** The installation's own plugin list, as `plugins.list` answers it. */
const Listed = Schema.Array(Schema.Struct({ id: Schema.String, status: Schema.String, missing: Schema.Array(Schema.Struct({ id: Schema.String })) }))

const openDiscover = (page: Page) => paletteRow({ page, query: 'Open Discover', value: 'action:panel.open:discover' })

/** A DOM signal, bounded: a view that never shows it names the selector instead of spending the test's deadline. */
const seeWithin = (page: Page, selector: string, text: string) =>
  Effect.promise(() => page.locator(selector, { hasText: text }).first().waitFor({ timeout: 5_000 }))

const click = (page: Page, selector: string) => Effect.promise(() => page.locator(selector).first().click())
/** The plugin's switch state, waited for: a write answers before the catalog it re-reads does, so it is bounded, not slept on. */
const seeState = (page: Page, plugin: string, state: 'enabled' | 'disabled') =>
  Effect.promise(() => page.locator(`#discover [data-toggle="${plugin}"][data-state="${state}"]`).first().waitFor({ timeout: 5_000 }))

describe('web: Discover', () => {
  it.layer(platform, { excludeTestServices: true })(it => {
    it.effect(
      'opens from the palette, switches a built-in off and back on, and shows the refusal a dependent plugin gives',
      () =>
        Effect.gen(function* () {
          const { paths, open, invoke, pageErrors } = yield* openLiveSession('[]')
          for (const viewport of viewports) {
            const page = yield* open(viewport)
            const shoot = (name: string) => paths.shoot(page, `discover-${viewport.name}-${name}.png`)
            const plugins = yield* Schema.decodeUnknownEffect(Listed)(yield* invoke('plugins.list', {}))
            // The shell's own core stays on: this proves the switch on a capability the pages around it do not run on.
            const core = new Set([
              'config',
              'plugin-manager',
              'threads',
              'runs',
              'usage',
              'decisions',
              'models',
              'tools',
              'agent-loop',
              'workspace',
              'checkpoints',
              'processes',
              'instructions',
            ])
            const switched = plugins.find(plugin => plugin.status === 'enabled' && plugin.missing.length === 0 && !core.has(plugin.id))
            assert.isDefined(switched, 'the dev profile loads at least one built-in outside the shell core that needs nothing')
            if (switched === undefined) return
            // A built-in other loaded plugins require: switching it off is refused, naming who needs it. It stays on, so
            // this refusal writes nothing and the rest of the run keeps its installation.
            const required = ['models', 'runs', 'threads', 'tools']
            const depended = plugins.find(plugin => plugin.status === 'enabled' && required.includes(plugin.id))
            assert.isDefined(depended, 'the dev profile loads a built-in another loaded plugin requires')
            if (depended === undefined) return

            yield* openDiscover(page)
            yield* seeVisible(page, '#discover')
            // The build carries the marketplace catalog (plugins.catalog): the list draws with no docs build first.
            yield* seeVisible(page, '#discover-plugins')
            yield* seeVisible(page, `#discover-plugins li[data-plugin="${switched.id}"]`)
            // The cards lead with their screenshots, read as the grid draws.
            yield* seeVisible(page, '#discover-plugins [data-thumb] img >> nth=0')
            yield* shoot('01-list')
            // Card size (owner r69): this panel's own URL state, under its panel id, so a second Discover keeps its own.
            // A narrow pane folds the display options behind the Display button; `menu-boxes` checks which one is drawn.
            const narrow = viewport.name !== 'desktop'
            if (narrow) yield* click(page, '#discover-display-toggle')
            yield* click(page, '#discover-display [data-discover-size="large"]')
            yield* seeVisible(page, '#discover-plugins ul[data-size="large"]')
            const sized = yield* Effect.promise(() => page.evaluate(() => globalThis.location.search))
            assert.match(sized, /p\.discover\.p\d+\.size=large/u, 'the size is written under the panel id')
            yield* click(page, '#discover-display [data-discover-size="medium"]')
            yield* seeVisible(page, '#discover-plugins ul[data-size="medium"]')
            if (narrow) {
              yield* pressKey(page, 'Escape')
              yield* seeVisible(page, '#discover-display-toggle[aria-expanded="false"]')
            }

            yield* click(page, `#discover-open-${switched.id}`)
            yield* seeVisible(page, '#discover-detail')
            // Back sits on the title row (owner round 38 item 7), and every screenshot of the strip answers: none stays waiting.
            yield* seeVisible(page, '[data-panel-header] #discover-back')
            yield* Effect.promise(() =>
              page.waitForFunction(() => document.querySelectorAll('#discover-shots [aria-busy="true"]').length === 0, undefined, { timeout: 20_000 }),
            )
            yield* shoot('02-detail')
            // A screenshot opens full screen in the image gallery (owner round 34 item 1); Escape closes it.
            yield* click(page, '#discover-shots [data-shot-open]')
            yield* seeVisible(page, '#image-gallery [data-gallery-image]')
            yield* shoot('02-gallery')
            yield* pressKey(page, 'Escape')
            yield* Effect.promise(() => page.locator('#image-gallery [data-gallery-image]').waitFor({ state: 'detached', timeout: 5_000 }))
            yield* click(page, '#discover-toggle')
            // A toast says what happened, with Undo (owner round 34 item 5): never the config file or a generation.
            yield* seeWithin(page, '#discover-toast', 'disabled')
            yield* seeState(page, switched.id, 'disabled')
            const toast = yield* Effect.promise(() => page.locator('#discover-toast').innerText())
            assert.notMatch(toast, /config\.json|generation|\//u, 'the toast names no path')
            yield* shoot('03-switched')

            // Undo: the same operation the other way, from the toast, and the page's switch says Disable again.
            yield* click(page, '#discover-toast [data-toast-undo]')
            yield* seeWithin(page, '#discover-toggle', 'Disable')
            yield* seeState(page, switched.id, 'enabled')
            yield* seeWithin(page, '#discover-toast', 'enabled')
            yield* shoot('03-undone')

            // A real refusal: switching off a plugin other loaded plugins require, where the operation names them. A plugin's
            // page replaces the list, so Back returns to it first.
            yield* click(page, '#discover-back')
            yield* click(page, `#discover-open-${depended.id}`)
            yield* click(page, '#discover-toggle')
            yield* seeWithin(page, '#discover-notice [data-tone="error"]', `require ${depended.id}`)
            yield* shoot('04-refused')
            // Nothing was written: the plugin other plugins need is still on.
            yield* seeState(page, depended.id, 'enabled')

            // A list grouped by state (owner round 34 item 4), as the address bar keeps it.
            yield* click(page, '#discover-back')
            if (narrow) yield* click(page, '#discover-display-toggle')
            yield* click(page, '#discover-display [data-discover-layout="list"]')
            yield* click(page, '#discover-group')
            yield* click(page, '[data-value="state"]')
            yield* seeVisible(page, '#discover-plugins section[data-group="on"]')
            if (narrow) yield* click(page, '#discover-display-toggle')
            // A row leads with the card's screenshot (owner r69), not a grey box with the name.
            yield* seeVisible(page, '#discover-plugins [data-plugin-tile] img >> nth=0')
            const url = yield* Effect.promise(() => page.evaluate(() => globalThis.location.search))
            assert.match(url, /p\.discover\.p\d+\.layout=list/u, "the layout is this panel's own URL state")
            assert.match(url, /p\.discover\.p\d+\.group=state/u, "the grouping is this panel's own URL state")
            yield* shoot('05-list-grouped')

            // Another tab and back (owner round 34 item 6): the filters the address bar gets back are the ones shown.
            if (viewport.name === 'desktop') {
              yield* click(page, '[data-filter-option="collaboration"]')
              yield* Effect.promise(() => page.locator('[data-wb-tab]', { hasText: 'New thread' }).first().click())
              // Every Discover parameter is the panel's own (`p.discover.<panel>.*`, plugin rule 7): it stays with the panel,
              // which is still in the dock.
              const elsewhere = yield* Effect.promise(() => page.evaluate(() => globalThis.location.search))
              assert.include(elsewhere, 'categories', "the Discover panel's own filter rides along with the panel")
              assert.match(elsewhere, /p\.discover\.p\d+\.layout=list/u, "the Discover panel's own layout rides along with the panel")
              yield* Effect.promise(() => page.locator('[data-wb-tab]', { hasText: 'Discover' }).first().click())
              yield* seeVisible(page, '[data-filter-option="collaboration"]:checked')
              yield* seeVisible(page, '#discover-display [data-discover-layout="list"][aria-pressed="true"]')
              yield* seeVisible(page, '#discover-plugins section[data-group="on"]')
            }
            yield* Effect.promise(() => page.close())
          }
          assert.deepStrictEqual(pageErrors, [], 'no page errors')
        }),
      liveTimeout,
    )
  })
})
