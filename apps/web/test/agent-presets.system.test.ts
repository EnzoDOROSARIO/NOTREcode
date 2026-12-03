import { assert, describe, it } from '@effect/vitest'
import { Effect, Schema } from 'effect'
import { openSession, platform, seeAttached, seeText, type Viewport, webmcpBrowser } from './dev-session.ts'
import { pairedTools } from './paired-page.ts'

/**
 * DSH's tools control in the real composer row (`thread.composer.start`, `plugins/agent-presets/src/ui/tools.ts`):
 * the default is `inherit`, the built-in `reviewer` (and `planner`) are offered, picking one calls `agentPresets.set`
 * and the header carries the choice (`[data-agent-preset="reviewer"]`), and the choice survives a reload because it is
 * stored server-side, not in the page. `MAOCODE_SCREENSHOTS=1` writes
 * `artifacts/presets-{desktop,phone}-0{1,2}-*.png`.
 */
const variants: ReadonlyArray<Viewport> = [
  { name: 'desktop', width: 1280, height: 800 },
  { name: 'phone', width: 390, height: 844, touch: true },
]

const CreatedThread = Schema.Struct({ id: Schema.String })
const Shown = Schema.Struct({ thread: Schema.Struct({ panel: Schema.String, threadId: Schema.String }) })

describe('web: the agent preset picker', () => {
  it.layer(platform, { excludeTestServices: true })(it => {
    it.effect(
      'offers the built-in presets, stores the pick and the header shows it again after a reload',
      () =>
        Effect.gen(function* () {
          const { paths, open, pageErrors } = yield* openSession(JSON.stringify([{ text: ['Noted.'] }]), { browserArgs: webmcpBrowser })
          for (const viewport of variants) {
            const page = yield* open(viewport)
            let tools = yield* pairedTools(page, viewport)
            const openThread = (threadId: string) =>
              Effect.gen(function* () {
                const shown = Schema.decodeUnknownSync(Shown)((yield* tools.call('page.thread.open', { threadId })).structuredContent)
                yield* tools.call('page.layout.activate', { panel: shown.thread.panel })
                return shown
              })
            const created = Schema.decodeUnknownSync(CreatedThread)(
              (yield* tools.call('threads.create', { title: `Presets ${viewport.name}` })).structuredContent,
            )
            yield* openThread(created.id)

            // DSH's tools control: the thread follows the installation (no preset: all tools) until it picks one.
            yield* seeAttached(page, '[data-agent-preset="none"] [data-thread-tools]:not([disabled])')
            assert.strictEqual(yield* Effect.promise(() => page.locator('[data-thread-tools]').innerText()), 'All tools')
            yield* Effect.promise(() => page.locator('[data-thread-tools]').click())
            yield* seeAttached(page, '[data-preset-option="reviewer"]')
            // The popover floats against the control once it is measured, a frame after it opened.
            yield* Effect.promise(() =>
              page.waitForFunction(
                () =>
                  !['', '0px'].includes(
                    document.querySelector('[data-preset-option]')?.closest('[role="menu"]')?.parentElement?.style.getPropertyValue('--anchor-width') ?? '',
                  ),
                null,
                { timeout: 5_000 },
              ),
            )
            yield* paths.shoot(page, `presets-${viewport.name}-01-picker.png`)

            yield* Effect.promise(() => page.locator('[data-preset-option="reviewer"]').click())
            yield* seeAttached(page, '[data-agent-preset="reviewer"]')
            yield* seeText(page, '[data-thread-tools]', 'Reviewer')

            // DSH's `+` is a menu: Plan mode turns read-only planning on, shown as a chip whose × leaves it.
            yield* Effect.promise(() => page.locator('[data-context-island="plus"] button[aria-haspopup="menu"]').click())
            yield* seeAttached(page, '[data-plus-action="plan"]:not([data-disabled])')
            yield* Effect.promise(() =>
              page.waitForFunction(
                () =>
                  !['', '0px'].includes(
                    document.querySelector('[data-plus-action]')?.closest('[role="menu"]')?.parentElement?.style.getPropertyValue('--anchor-width') ?? '',
                  ),
                null,
                { timeout: 5_000 },
              ),
            )
            yield* paths.shoot(page, `composer-${viewport.name}-01-plus.png`)
            yield* Effect.promise(() => page.locator('[data-plus-action="plan"]').click())
            yield* seeAttached(page, '[data-context-island="plan"] [data-mode="plan"]')
            yield* paths.shoot(page, `composer-${viewport.name}-02-planning.png`)
            yield* Effect.promise(() => page.locator('[data-context-island="plan"] button[aria-label="Leave plan mode"]').click())
            yield* Effect.promise(() => page.locator('[data-context-island="plan"] [data-mode="plan"]').waitFor({ state: 'detached', timeout: 10_000 }))
            yield* paths.shoot(page, `presets-${viewport.name}-02-chosen.png`)

            // The choice is a config write on the server: a fresh page load resolves the same preset.
            yield* Effect.promise(() => page.reload())
            yield* seeAttached(page, '#connection[data-status="connected"]')
            // A pairing belongs to one connection: the reload dropped it, so the page pairs again.
            tools = yield* pairedTools(page, viewport)
            yield* openThread(created.id)
            yield* seeAttached(page, '[data-agent-preset="reviewer"]')
            yield* Effect.promise(() => page.close())
          }
          assert.deepStrictEqual(pageErrors, [], 'no page errors')
        }).pipe(Effect.scoped),
      // Justified: one dev server boot and Chromium, then two viewports that each create a thread, pick a preset and reload.
      90_000,
    )
  })
})
