import { assert, describe, it } from '@effect/vitest'
import { Effect } from 'effect'
import { count, fill, openSession, platform, press, seeAttached, seeText, type Viewport } from './dev-session.ts'

const viewports: ReadonlyArray<Viewport> = [
  { name: 'desktop', width: 1280, height: 800 },
  { name: 'phone', width: 390, height: 844 },
]

const script = JSON.stringify([{ text: ['Deploy started.'] }, { text: ['Deploy started.'] }])

describe('web: Wake me when…', () => {
  it.layer(platform, { excludeTestServices: true })(it => {
    it.effect(
      'the thread header schedules a wake on a timer and on a PR merge, lists them and cancels one',
      () =>
        Effect.gen(function* () {
          const { paths, open, pageErrors } = yield* openSession(script)
          for (const viewport of viewports) {
            const page = yield* open(viewport)
            const shoot = (name: string) => paths.shoot(page, `${viewport.name}-wake-${name}.png`)

            yield* fill(page, '#message-draft', `Ship it (${viewport.name})`)
            yield* press(page, '#message-draft', 'Enter')
            yield* seeText(page, '#messages', 'Deploy started.')

            yield* Effect.promise(() => page.locator('#wake-button').click())
            yield* seeAttached(page, '#wake-menu')
            yield* shoot('01-menu')

            yield* Effect.promise(() => page.locator('#wake-30m').click())
            yield* seeText(page, '#wake-list', 'after 30 minutes')

            yield* fill(page, '#wake-pr', 'astahmer/maocode#12')
            yield* Effect.promise(() => page.locator('#wake-pr-merged').click())
            yield* seeText(page, '#wake-list', 'PR astahmer/maocode#12 merged')
            yield* shoot('02-scheduled')
            assert.strictEqual(yield* count(page, '#wake-list li', ''), 2)

            yield* Effect.promise(() => page.locator('#wake-list li', { hasText: 'after 30 minutes' }).getByRole('button').click())
            yield* Effect.promise(() => page.locator('#wake-list li', { hasText: 'after 30 minutes' }).waitFor({ state: 'detached', timeout: 0 }))
            assert.strictEqual(yield* count(page, '#wake-list li', ''), 1)

            // Escape closes it from inside the menu; the header button toggles it from anywhere.
            yield* Effect.promise(() => page.locator('#wake-30m').focus())
            yield* Effect.promise(() => page.keyboard.press('Escape'))
            yield* Effect.promise(() => page.locator('#wake-menu').waitFor({ state: 'detached', timeout: 0 }))
            yield* Effect.promise(() => page.locator('#wake-button').click())
            yield* seeAttached(page, '#wake-menu')
            yield* Effect.promise(() => page.locator('#wake-button').click())
            yield* Effect.promise(() => page.locator('#wake-menu').waitFor({ state: 'detached', timeout: 0 }))
            yield* Effect.promise(() => page.close())
          }
          assert.deepStrictEqual(pageErrors, [])
        }).pipe(Effect.scoped),
      // Boots the dev server (Vite + runtime) and Chromium, then two viewports of turns and clicks.
      60_000,
    )
  })
})
