import { assert, describe, it } from '@effect/vitest'
import type { Page } from '@playwright/test'
import { Effect } from 'effect'
import { fill, openSession, platform, pressKey, seeAttached, seeText, type Viewport } from './dev-session.ts'

/**
 * The registry islands on the real app (`plans/ui-parity.md` W1): each panel opens from the palette by keyboard alone,
 * through the panel kind the registry adds to the layout and the host that mounts the island. The dev profile runs the
 * runtime's built-ins plus models and the agent loop, so a panel whose operations come from an optional capability
 * (workspaces, checkpoints) reports that honestly — a read refused by the transport draws the operation's own hint as
 * `role="alert"`, and a per-thread panel without a thread says how to open one — never a blank panel. Screenshots under
 * `apps/web/artifacts/` (desktop 1280 and phone 390) with `MAOCODE_SCREENSHOTS=1`.
 */

const viewports: ReadonlyArray<Viewport> = [
  { name: 'desktop', width: 1280, height: 800 },
  { name: 'phone', width: 390, height: 844, touch: true },
]

const script = JSON.stringify([{ text: ['Nothing to run here.'] }])
const modKey = globalThis.process?.platform === 'darwin' ? 'Meta' : 'Control'

/** Opens the palette by keyboard alone and runs the row `query` narrows the list to. */
const openFromPalette = (page: Page, query: string) =>
  Effect.gen(function* () {
    yield* pressKey(page, `${modKey}+k`)
    yield* seeAttached(page, '#palette-input')
    yield* fill(page, '#palette-input', query)
    yield* pressKey(page, 'Enter')
  })

describe('web: registry islands', () => {
  it.layer(platform, { excludeTestServices: true })(it => {
    it.effect(
      'opens both island panels from the palette by keyboard and draws where each one starts',
      () =>
        Effect.gen(function* () {
          const { paths, open, pageErrors } = yield* openSession(script)

          for (const viewport of viewports) {
            const page = yield* open(viewport)
            const shoot = (name: string) => paths.shoot(page, `${name}-${viewport.name}.png`)

            // Workspaces: the panel mounts and its read reaches the connection, which reports what the app does not run.
            yield* openFromPalette(page, 'Open Workspaces')
            yield* seeAttached(page, '#island-workspaces')
            yield* seeAttached(page, '#workspaces-panel')
            yield* seeText(page, '#workspaces-error', 'workspaces.list')
            yield* shoot('workspaces-01-panel')

            // Checkpoints: no thread is focused, so the panel says what opens one instead of reading nothing.
            yield* openFromPalette(page, 'Open Checkpoints')
            yield* seeAttached(page, '#island-checkpoints')
            yield* seeText(page, '[data-checkpoints-panel] [data-checkpoints-empty]', 'Open a thread to see its checkpoints')
            yield* shoot('checkpoints-01-panel')
            yield* Effect.promise(() => page.close())
          }

          assert.deepStrictEqual(pageErrors, [], 'no page errors: each island mounts and draws its own state')
        }).pipe(Effect.scoped),
      // Boots the dev server (Vite + runtime) and Chromium, then two viewports: measured ~21 s.
      120_000,
    )
  })
})
