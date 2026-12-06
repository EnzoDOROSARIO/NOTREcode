import { assert, describe, it } from '@effect/vitest'
import { Effect, Schema } from 'effect'
import { fill, openSession, platform, press, seeAttached, seeText, type Viewport, webmcpBrowser } from './dev-session.ts'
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
const Listed = Schema.Struct({ threads: Schema.Array(Schema.Struct({ id: Schema.String, title: Schema.String })) })
const Resolved = Schema.Struct({ preset: Schema.NullOr(Schema.Struct({ id: Schema.String })), selectedBy: Schema.String })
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

            // DSH's `+` opens the composer's commands: /plan turns read-only planning on, shown as a chip whose × leaves it.
            yield* Effect.promise(() => page.locator('[data-context-island="plus"] button').click())
            yield* Effect.promise(() => page.locator('[data-mention="command"]', { hasText: '/plan' }).click())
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

            // A restricted preset keeps every tool but refuses some calls: the menu's details say how many.
            yield* Effect.promise(() => page.locator('[data-thread-tools]').click())
            yield* Effect.promise(() => page.locator('[data-preset-option="executor"]').click())
            yield* seeAttached(page, '[data-agent-preset="executor"]')
            yield* Effect.promise(() => page.locator('[data-thread-tools]').click())
            yield* seeAttached(page, '[data-preset-option="executor"]')
            yield* seeText(page, '[data-tools-detail]', 'kinds of call')
            // The default leads the menu with its mark, and picking it is how the thread follows the default again.
            yield* seeAttached(page, '[role="menu"] [data-preset-option]:first-child[data-default]')
            yield* paths.shoot(page, `presets-${viewport.name}-05-executor.png`)
            yield* Effect.promise(() => page.close())
          }
          assert.deepStrictEqual(pageErrors, [], 'no page errors')
        }).pipe(Effect.scoped),
      // Justified: one dev server boot and Chromium, then two viewports that each create a thread, pick a preset and reload.
      90_000,
    )

    it.effect(
      'a new thread picks its tools before its first message, and that first turn already runs with them',
      () =>
        Effect.gen(function* () {
          const { paths, open, pageErrors } = yield* openSession(JSON.stringify([{ text: ['Noted.'] }, { text: ['Noted.'] }]), {
            browserArgs: webmcpBrowser,
          })
          for (const viewport of variants) {
            const page = yield* open(viewport)
            const tools = yield* pairedTools(page, viewport)
            yield* tools.call('page.thread.new', {})
            // No thread exists yet, and the control is already live.
            yield* seeAttached(page, '[data-thread-tools]:not([disabled])')
            yield* Effect.promise(() => page.locator('[data-thread-tools]').click())
            yield* seeAttached(page, '[data-preset-option="reviewer"]')
            yield* paths.shoot(page, `presets-${viewport.name}-03-new-thread-picker.png`)
            yield* Effect.promise(() => page.locator('[data-preset-option="reviewer"]').click())
            yield* seeText(page, '[data-thread-tools]', 'Reviewer')
            const title = `Before the first message ${viewport.name}`
            yield* fill(page, '#message-draft', title)
            yield* press(page, '#message-draft', 'Enter')
            yield* seeText(page, '#messages', 'Noted.')
            yield* seeAttached(page, '[data-agent-preset="reviewer"]')
            yield* paths.shoot(page, `presets-${viewport.name}-04-new-thread-sent.png`)
            const listed = Schema.decodeUnknownSync(Listed)((yield* tools.call('threads.list', {})).structuredContent)
            const thread = listed.threads.find(candidate => candidate.title === title)
            assert.isDefined(thread, 'the first message created the thread')
            const resolved = Schema.decodeUnknownSync(Resolved)((yield* tools.call('agentPresets.resolve', { threadId: thread?.id ?? '' })).structuredContent)
            assert.deepStrictEqual({ preset: resolved.preset?.id, selectedBy: resolved.selectedBy }, { preset: 'reviewer', selectedBy: 'thread' })
            yield* Effect.promise(() => page.close())
          }
          assert.deepStrictEqual(pageErrors, [], 'no page errors')
        }).pipe(Effect.scoped),
      // Justified: one dev server boot and Chromium, then two viewports that each start a thread with a scripted turn.
      90_000,
    )
  })
})
