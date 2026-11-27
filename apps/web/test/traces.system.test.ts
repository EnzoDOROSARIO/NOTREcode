import { assert, describe, it } from '@effect/vitest'
import { Effect } from 'effect'
import { click, fill, openSession, openSettings, platform, press, seeAttached, seeText, settingsTab, type Viewport } from './dev-session.ts'

const viewports: ReadonlyArray<Viewport> = [
  { name: 'desktop', width: 1280, height: 800 },
  { name: 'phone', width: 390, height: 844 },
]

const phone = (viewport: Viewport) => viewport.width < 640

const script = JSON.stringify([
  { text: ['Traced.'], usage: { inputTokens: 120, outputTokens: 8 } },
  { text: ['Traced.'], usage: { inputTokens: 120, outputTokens: 8 } },
])

describe('web: traces', () => {
  it.layer(platform, { excludeTestServices: true })(it => {
    it.effect(
      'Settings › Traces turns tracing on, lists the traced turn, opens its span waterfall and inspects its run',
      () =>
        Effect.gen(function* () {
          const { paths, open, pageErrors } = yield* openSession(script)
          for (const viewport of viewports) {
            const page = yield* open(viewport)
            const shoot = (name: string) => paths.shoot(page, `traces-${viewport.name}-${name}.png`)
            const openTraces = Effect.gen(function* () {
              yield* openSettings(page, viewport)
              yield* settingsTab(page, 'Traces')
              yield* seeAttached(page, '#traces')
            })

            if (!phone(viewport)) {
              // Off by default: nothing is traced until the user turns it on here.
              yield* openTraces
              yield* seeAttached(page, '#traces-off')
              yield* shoot('01-off')
              yield* click(page, 'button', 'Turn tracing on')
              yield* seeAttached(page, '#inspect-form')
              yield* press(page, '#traces', 'Escape')
            }

            yield* fill(page, '#message-draft', `Trace this turn (${viewport.name})`)
            yield* press(page, '#message-draft', 'Enter')
            yield* seeText(page, '#messages', 'Traced.')

            yield* openTraces
            // Spans are written by a background fiber after the call ends: refresh until the turn's trace is stored.
            const row = page.locator('#traces-list button:not([data-run=""])').first()
            yield* Effect.promise(async () => {
              for (let attempt = 0; attempt < 20; attempt++) {
                await page.getByRole('button', { name: 'Refresh', exact: true }).click()
                if (
                  await row.waitFor({ state: 'attached', timeout: 500 }).then(
                    () => true,
                    () => false,
                  )
                )
                  return
              }
              throw new Error('no stored trace of a run after 20 refreshes')
            })
            yield* shoot('02-list')

            const runId = (yield* Effect.promise(() => row.getAttribute('data-run'))) ?? ''
            assert.notStrictEqual(runId, '')
            yield* Effect.promise(() => row.click())
            yield* seeText(page, '#trace-spans', 'op models.invoke')
            yield* seeText(page, '#trace-spans', 'op usage.record')
            yield* shoot('03-waterfall')

            // The Settings section list draws a Back of its own on a phone: target this panel's by id.
            yield* Effect.promise(() => page.locator('#trace-back').click())
            yield* fill(page, '#inspect-run', runId)
            yield* click(page, 'button', 'Inspect run')
            yield* seeText(page, '#run-inspection', 'agent.turn · completed')
            yield* seeText(page, '#inspection-timeline', 'step:1:model')
            yield* seeText(page, '#inspection-usage', 'scripted')
            yield* shoot('04-inspector')
            yield* Effect.promise(() => page.close())
          }
          assert.deepStrictEqual(pageErrors, [])
        }).pipe(Effect.scoped),
      // Boots the dev server (Vite + runtime) and Chromium, then two viewports with a turn each.
      90_000,
    )
  })
})
