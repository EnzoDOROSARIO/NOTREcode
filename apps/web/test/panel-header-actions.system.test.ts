import { assert, describe, it } from '@effect/vitest'
import type { Page } from '@playwright/test'
import { Effect, FileSystem, Path } from 'effect'
import { invokeOperation, jj } from '@maocode/kernel-test/child'
import { fill, openSession, platform, pressKey, type Viewport } from './dev-session.ts'

/**
 * A view's own actions in the frame round it (owner round 29, a demo before approval): the Processes kind declares New
 * terminal and Open preview as primary and Show machine load as folded, and the frame draws them at the end of its strip in the centre, in
 * its title bar when it sits in a sidebar (where the view's own header is dropped), and in the phone's switcher row.
 * Three real processes seed the list. Screenshots under `apps/web/artifacts/panel-header-actions/` with
 * `MAOCODE_SCREENSHOTS=1`.
 */

const viewports: ReadonlyArray<Viewport> = [
  { name: 'desktop', width: 1280, height: 800 },
  { name: 'phone', width: 390, height: 844, touch: true },
]

const script = JSON.stringify([])
const modKey = globalThis.process?.platform === 'darwin' ? 'Meta' : 'Control'

const see = (page: Page, selector: string, timeout = 15_000) => Effect.promise(() => page.locator(selector).first().waitFor({ state: 'attached', timeout }))

/** Runs the palette row `query` names, opening the palette again until the plugin's row has arrived. */
const openFromPalette = (page: Page, query: string) =>
  Effect.gen(function* () {
    const row = page.locator('#palette-list [role="option"]', { hasText: query }).first()
    for (let attempt = 0; attempt < 12; attempt++) {
      yield* pressKey(page, `${modKey}+k`)
      yield* see(page, '#palette-input')
      yield* fill(page, '#palette-input', query)
      if (
        yield* Effect.promise(() =>
          row.waitFor({ timeout: 1_500 }).then(
            () => true,
            () => false,
          ),
        )
      ) {
        yield* Effect.promise(() => row.click())
        return
      }
      yield* pressKey(page, 'Escape')
    }
    throw new Error(`the palette never offered a row for ${query}`)
  })

const makeProject = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const root = yield* fs.makeTempDirectoryScoped({ prefix: 'maocode-panel-actions-' })
  const project = path.join(root, 'project')
  yield* fs.makeDirectory(project, { recursive: true })
  yield* jj({ args: ['git', 'init'], cwd: project })
  return project
})

const actionsIn = (page: Page, scope: string) => Effect.promise(() => page.locator(`${scope} [data-wb-panel-action]`).count())

describe('web: panel header actions', () => {
  it.layer(platform, { excludeTestServices: true })(it => {
    it.effect(
      'draws the Processes view’s declared actions in its strip, its sidebar bar and the phone row, and New terminal opens one',
      () =>
        Effect.gen(function* () {
          const { paths, open, pageErrors } = yield* openSession(script)
          const project = yield* makeProject
          let seeded = false
          for (const viewport of viewports) {
            const page = yield* open(viewport)
            const shoot = (name: string) => paths.shoot(page, `panel-header-actions/${viewport.name}-${name}.png`)
            const server = yield* Effect.promise(() => page.locator('meta[name="maocode-server"]').getAttribute('content'))
            const token = yield* Effect.promise(() => page.locator('meta[name="maocode-token"]').getAttribute('content'))
            assert.isNotNull(server, 'the page carries its transport URL')
            assert.isNotNull(token, 'the page carries its token')
            if (!seeded) {
              const start = (name: string, command: string) =>
                invokeOperation({ server, token, operation: 'processes.start', input: { name, command, cwd: project } })
              yield* start('web-dev', 'echo "VITE ready on :5173"; sleep 120')
              yield* start('typecheck-watch', 'echo "watching 412 files"; sleep 120')
              yield* start('storybook', 'echo "port 6006 in use"; exit 1')
              seeded = true
            }
            yield* openFromPalette(page, 'Open Processes')
            yield* see(page, '[data-process="web-dev"]')
            yield* shoot('center')
            if (viewport.name === 'phone') {
              assert.strictEqual(yield* actionsIn(page, '[data-wb-phone-actions]'), 1, 'the phone row draws the first primary')
            } else {
              assert.strictEqual(yield* actionsIn(page, '[data-wb-center] [data-active-group="true"]'), 2, 'the strip draws the two primaries')
              // The thread's preview needs a thread: it stays in its place, dimmed, saying why.
              const preview = page.locator('[data-wb-center] [data-wb-panel-action="preview"]').first()
              assert.strictEqual(yield* Effect.promise(() => preview.getAttribute('aria-disabled')), 'true')
              // The group menu's Move to left sidebar: the view's own header is dropped there, its actions are not.
              yield* Effect.promise(() => page.locator('[data-wb-center] [data-active-group="true"] [data-wb-menu]').first().click())
              yield* Effect.promise(() => page.locator('[data-wb-action="toLeft"]').first().click())
              yield* see(page, '[data-wb-dock="left"] [data-process="web-dev"]')
              yield* shoot('sidebar')
              assert.strictEqual(yield* actionsIn(page, '[data-wb-dock="left"]'), 2, 'the sidebar bar draws the two primaries')
              yield* Effect.promise(() => page.locator('[data-wb-dock="left"] [data-wb-menu]').first().click())
              yield* see(page, '[data-wb-dock="left"] [data-wb-panel-action-item="host"]')
              yield* shoot('sidebar-menu')
              yield* pressKey(page, 'Escape')
              yield* Effect.promise(() => page.locator('[data-wb-dock="left"] [data-wb-panel-action="terminal"]').click())
              yield* Effect.promise(() =>
                page
                  .getByRole('tab', { name: /Terminal/ })
                  .first()
                  .waitFor({ timeout: 15_000 }),
              )
              yield* shoot('terminal-opened')
              // The phone pass reuses this layout: the terminal leaves, so the phone shows Processes.
              yield* Effect.promise(() => page.getByRole('button', { name: 'Close Terminal' }).first().click())
            }
            // The last page leaves the installation clean: the supervisor stops with its processes.
            if (viewport === viewports.at(-1)) yield* invokeOperation({ server, token, operation: 'processes.shutdown', input: { confirm: true } })
            yield* Effect.promise(() => page.close())
          }
          assert.deepStrictEqual(pageErrors, [])
        }).pipe(Effect.scoped),
      // Boots the dev server and Chromium, then two viewports.
      180_000,
    )
  })
})
