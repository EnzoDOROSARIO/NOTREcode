import { assert, describe, it } from '@effect/vitest'
import { pageTools } from '@maocode/webmcp/driver'
import { Effect, Schema } from 'effect'
import { openSession, platform, seeAttached, type Viewport, webmcpBrowser } from './dev-session.ts'

/**
 * The preset picker in the real thread header (`thread.header.actions`, `plugins/agent-presets/ui/preset-picker.js`):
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

const select = 'select[aria-label="Agent preset for the next turn"]'

describe('web: the agent preset picker', () => {
  it.layer(platform, { excludeTestServices: true })(it => {
    it.effect(
      'offers the built-in presets, stores the pick and the header shows it again after a reload',
      () =>
        Effect.gen(function* () {
          const { paths, open, pageErrors } = yield* openSession(JSON.stringify([{ text: ['Noted.'] }]), { browserArgs: webmcpBrowser })
          for (const viewport of variants) {
            const page = yield* open(viewport)
            const tools = pageTools(page)
            const openThread = (threadId: string) =>
              Effect.gen(function* () {
                const shown = Schema.decodeUnknownSync(Shown)((yield* Effect.promise(() => tools.call('page.thread.open', { threadId }))).structuredContent)
                yield* Effect.promise(() => tools.call('page.layout.activate', { panel: shown.thread.panel }))
                return shown
              })
            yield* Effect.promise(() => tools.ready(['threads.create', 'page.thread.open']))
            const created = Schema.decodeUnknownSync(CreatedThread)(
              (yield* Effect.promise(() => tools.call('threads.create', { title: `Presets ${viewport.name}` }))).structuredContent,
            )
            yield* openThread(created.id)

            yield* seeAttached(page, '[data-agent-preset] option[value="reviewer"]')
            assert.strictEqual(
              yield* Effect.promise(() => page.locator(select).inputValue()),
              'inherit',
              'a thread without its own preset follows the installation default',
            )
            yield* paths.shoot(page, `presets-${viewport.name}-01-picker.png`)

            yield* Effect.promise(() => page.locator(select).selectOption('reviewer'))
            yield* seeAttached(page, '[data-agent-preset="reviewer"]')
            yield* paths.shoot(page, `presets-${viewport.name}-02-chosen.png`)

            // The choice is a config write on the server: a fresh page load resolves the same preset.
            yield* Effect.promise(() => page.reload())
            yield* seeAttached(page, '#connection[data-status="connected"]')
            yield* Effect.promise(() => tools.ready(['page.thread.open']))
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
