import { assert, describe, it } from '@effect/vitest'
import type { Page } from '@playwright/test'
import { Effect } from 'effect'
import { openSession, platform, pressKey, seeAttached, seeText, type Viewport } from './dev-session.ts'

const viewports: ReadonlyArray<Viewport> = [
  { name: 'desktop', width: 1280, height: 800 },
  { name: 'phone', width: 390, height: 844, touch: true },
]

const script = JSON.stringify(viewports.map(viewport => ({ text: [`Answered (${viewport.name}).`] })))

const draft = (page: Page) => Effect.promise(() => page.locator('#message-draft').inputValue())

describe('web: the composer is an Effect UI body the thread view hosts', () => {
  it.layer(platform, { excludeTestServices: true })(it => {
    it.effect(
      'Shift+Enter keeps typing, Enter sends and clears the field, `/` on an empty field opens the palette',
      () =>
        Effect.gen(function* () {
          const { paths, open, pageErrors } = yield* openSession(script)
          for (const viewport of viewports) {
            const page = yield* open(viewport)
            const shoot = (name: string) => paths.shoot(page, `composer-${viewport.name}-${name}.png`)
            yield* seeAttached(page, '#message-draft')
            const send = page.locator('#send')
            assert.isTrue(yield* Effect.promise(() => send.isDisabled()), 'Send waits for text')

            yield* Effect.promise(() => page.locator('#message-draft').click())
            yield* Effect.promise(() => page.keyboard.type('First line'))
            yield* pressKey(page, 'Shift+Enter')
            yield* Effect.promise(() => page.keyboard.type(`second (${viewport.name})`))
            assert.strictEqual(yield* draft(page), `First line\nsecond (${viewport.name})`)
            assert.isFalse(yield* Effect.promise(() => send.isDisabled()), 'Send takes the draft')
            yield* shoot('01-draft')

            yield* pressKey(page, 'Enter')
            yield* seeText(page, '#messages', `Answered (${viewport.name}).`)
            assert.strictEqual(yield* draft(page), '', 'a sent draft leaves the field')
            yield* shoot('02-sent')

            yield* Effect.promise(() => page.locator('#message-draft').focus())
            yield* pressKey(page, '/')
            yield* seeAttached(page, '#palette-input')
            assert.strictEqual(yield* draft(page), '', 'the slash opened the palette instead of typing')
            yield* pressKey(page, 'Escape')
            yield* Effect.promise(() => page.close())
          }
          assert.deepStrictEqual(pageErrors, [])
        }).pipe(Effect.scoped),
      // Boots the dev server (Vite + runtime) and Chromium, then one turn per viewport.
      60_000,
    )
  })
})
