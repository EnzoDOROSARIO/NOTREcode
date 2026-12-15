import { assert, describe, it } from '@effect/vitest'
import { Effect, FileSystem, Path } from 'effect'
import { fill, notreCli, openSession, platform, press, seeAttached, type Viewport } from '@notrecode/web-plugin/testing'

/**
 * Stop on a turn that does not reach a step boundary, in the real app at 1280 and 390 px: a scripted turn runs a command
 * held open by a gate file nobody opens, so Stop only records the cancel and the turn keeps running. Once it ran on past
 * `web.forceStopAfter` (1 s here), the same seat reads Force stop, and pressing it ends the turn `cancelled` at once.
 *
 * Screenshots under `plugins/threads/artifacts/force-stop/` with `NOTRECODE_SCREENSHOTS=1`.
 */

const viewports: ReadonlyArray<Viewport> = [
  { name: 'desktop', width: 1280, height: 800 },
  { name: 'phone', width: 390, height: 844, touch: true },
]

describe('web: Stop becomes Force stop on a turn that runs on', () => {
  it.layer(platform, { excludeTestServices: true })(it => {
    it.effect(
      'a turn still running after Stop offers Force stop, which cancels it',
      () =>
        Effect.gen(function* () {
          const path = yield* Path.Path
          const fs = yield* FileSystem.FileSystem
          const project = path.resolve(import.meta.dirname, '..')
          const gates = yield* fs.makeTempDirectoryScoped({ prefix: 'notrecode-force-stop-' })
          const gate = (viewport: Viewport) => path.join(gates, `${viewport.name}.open`)
          // Whatever the stop did to the command, the gate opens at the end so no loop outlives the test.
          yield* Effect.addFinalizer(() => Effect.ignore(Effect.forEach(viewports, viewport => fs.writeFileString(gate(viewport), ''))))
          const script = JSON.stringify(
            viewports.map(viewport => ({
              match: `Hang on ${viewport.name}`,
              toolCalls: [{ id: `${viewport.name}-hang`, name: 'shell_run', params: { command: `while [ ! -e ${gate(viewport)} ]; do sleep 0.05; done` } }],
            })),
          )
          yield* fs.makeDirectory(path.join(project, 'artifacts', 'force-stop'), { recursive: true })
          const { open, paths, pageErrors, home } = yield* openSession(script, { devArgs: ['--project', project], artifacts: path.join(project, 'artifacts') })
          for (const args of [
            ['config', 'set', 'agent-loop.agents', JSON.stringify([{ id: 'default', tools: ['shell.run'] }])],
            ['config', 'set', 'approvals.mode', 'full-access'],
            ['config', 'set', 'web.forceStopAfter', '1'],
          ])
            yield* notreCli(home, args)
          for (const viewport of viewports) {
            const page = yield* open(viewport)
            yield* fill(page, '#message-draft', `Hang on ${viewport.name}`)
            yield* press(page, '#message-draft', 'Enter')
            yield* Effect.promise(() => page.locator('[data-part="calls-head"][data-status="running"]', { hasText: 'while' }).waitFor({ timeout: 60_000 }))
            // While a tool runs, nothing in the composer row passes the card's edge (the phone row used to spill out).
            const row = yield* Effect.promise(() =>
              page.evaluate(() => {
                const card = document.querySelector('[data-part="composer-card"]')?.getBoundingClientRect()
                if (card === undefined) return null
                const past = [...document.querySelectorAll<HTMLElement>('[data-part="composer-bar"] *')]
                  .filter(element => element.getClientRects().length > 0)
                  .map(element => ({ element, box: element.getBoundingClientRect() }))
                  .filter(({ box }) => box.width > 0 && box.height > 0 && (box.right > card.right + 1 || box.left < card.left - 1))
                  .map(({ element, box }) => ({
                    part: element.getAttribute('data-part') ?? element.id ?? element.getAttribute('aria-label') ?? element.tagName,
                    left: Math.round(box.left),
                    right: Math.round(box.right),
                    cardRight: Math.round(card.right),
                    text: (element.textContent ?? '').slice(0, 40),
                  }))
                return { cardRight: Math.round(card.right), past: past.slice(0, 12) }
              }),
            )
            yield* paths.shoot(page, `force-stop/${viewport.name}-00-running.png`)
            assert.isNotNull(row, 'the composer card is drawn')
            assert.deepStrictEqual(row?.past ?? [], [], `nothing passes the composer card's edge (card right ${row?.cardRight})`)

            yield* Effect.promise(() => page.locator('#interrupt[aria-label="Stop"]').click())
            const force = page.locator('#interrupt[aria-label="Force stop"]')
            yield* Effect.promise(() => force.waitFor({ timeout: 30_000 }))
            yield* seeAttached(page, '#run-state[data-state="running"]')
            // A desktop says it in words; a phone folds them to the icon seat, as the Answer seat does.
            assert.strictEqual(yield* Effect.promise(() => force.innerText()), viewport.name === 'desktop' ? 'Force stop' : '')
            yield* paths.shoot(page, `force-stop/${viewport.name}-01-force-stop.png`)

            yield* Effect.promise(() => force.click())
            yield* seeAttached(page, '#run-state[data-state="cancelled"]')
            yield* seeAttached(page, '#send')
            yield* paths.shoot(page, `force-stop/${viewport.name}-02-cancelled.png`)
            yield* Effect.promise(() => page.close())
          }
          assert.deepStrictEqual(pageErrors, [])
        }).pipe(Effect.scoped),
      // Boots the dev server and Chromium, then per viewport one turn held open until it is force-stopped.
      240_000,
    )
  })
})
