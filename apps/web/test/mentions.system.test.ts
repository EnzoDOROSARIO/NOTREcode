import { assert, describe, it } from '@effect/vitest'
import type { Page } from '@playwright/test'
import { Effect, Path } from 'effect'
import { fill, openSession, platform, press, seeAttached, seeVisible, type Viewport } from './dev-session.ts'

/**
 * VISION 4.14 on the real page: typing `@` in a thread's composer opens one ranked list over the field (the project's
 * files, then the other threads, then the agents), `@agent:` narrows it to that kind, Enter inserts the typed token
 * instead of sending, and the token travels with the message. Desktop and phone; `MAOCODE_SCREENSHOTS=1` writes
 * `artifacts/mentions-{desktop,phone}-0{1,2}-*.png`.
 */
const viewports: ReadonlyArray<Viewport> = [
  { name: 'desktop', width: 1280, height: 800 },
  { name: 'phone', width: 390, height: 844, touch: true },
]

// Two scripted answers per viewport: the message that opens the thread, then the message that mentions.
const answer = { text: ['Noted: the token reached the turn.'] }
const script = JSON.stringify([answer, answer, answer, answer])

const field = '#message-draft'
const menu = '#mentions'

/** The composer's value, once it holds the token the person picked. */
/** The first element a selector names, visible: the menu lists several rows of one kind. */
const seeFirst = (page: Page, selector: string) => Effect.promise(() => page.locator(selector).first().waitFor({ state: 'visible', timeout: 0 }))

/** The composer's value, once it holds the token the person picked. */
const waitForValue = (page: Page, pattern: string) =>
  Effect.promise(() =>
    page.waitForFunction(
      ([selector, matched]) => new RegExp(matched).test(document.querySelector<HTMLTextAreaElement>(selector)?.value ?? ''),
      [field, pattern] as const,
      { timeout: 0 },
    ),
  )

describe('web: the composer @ mentions', () => {
  it.layer(platform, { excludeTestServices: true })(it => {
    it.effect(
      'typing @ offers files, threads and agents, @agent: narrows it, and the picked token sends with the message',
      () =>
        Effect.gen(function* () {
          const path = yield* Path.Path
          // The session runs as this repository, so the thread's workspace is a real one and `@` has files to offer.
          const project = path.resolve(import.meta.dirname, '..', '..')
          const { paths, open, pageErrors } = yield* openSession(script, { devArgs: ['--project', project] })
          for (const viewport of viewports) {
            const page = yield* open(viewport)
            const shoot = (name: string) => paths.shoot(page, `mentions-${viewport.name}-${name}.png`)

            // The composer belongs to a thread once the first message made one: `@` then reads that thread's workspace.
            yield* seeAttached(page, field)
            yield* fill(page, field, `Mentions on the ${viewport.name}`)
            yield* press(page, field, 'Enter')
            yield* Effect.promise(() => page.locator('#messages', { hasText: 'Noted: the token reached the turn.' }).waitFor({ timeout: 0 }))

            yield* fill(page, field, 'read ')
            yield* press(page, field, '@')
            yield* seeVisible(page, menu)
            yield* seeFirst(page, `${menu} [data-mention="file"]`)
            assert.strictEqual(
              yield* Effect.promise(() => page.locator(menu).getAttribute('role')),
              'listbox',
              'the list is one listbox over the field it completes',
            )
            yield* shoot('01-open')

            // A typed kind narrows the list: `@agent:` offers the agents and nothing else.
            yield* Effect.promise(() => page.locator(field).type('agent:', { delay: 20 }))
            // The list narrows as the kind is typed: no row of another kind survives it.
            const onlyAgents = `${menu} [role="option"]:not([data-mention="agent"])`
            yield* Effect.promise(() => page.waitForFunction(selector => document.querySelectorAll(selector).length === 0, onlyAgents, { timeout: 0 }))
            yield* seeFirst(page, `${menu} [data-mention="agent"]`)
            assert.strictEqual(yield* Effect.promise(() => page.locator(onlyAgents).count()), 0, 'a typed @agent: lists the agents only')

            // Enter inserts the token and closes the list; it never sends the message.
            yield* press(page, field, 'Enter')
            yield* waitForValue(page, '^read @agent:[-\\w.:]+ $')
            yield* Effect.promise(() => page.locator(menu).waitFor({ state: 'detached', timeout: 0 }))
            yield* shoot('02-inserted')

            // The token is the message: it travels as typed, and the answer lands under it.
            yield* press(page, field, 'Enter')
            yield* Effect.promise(() => page.locator('#messages', { hasText: '@agent:' }).waitFor({ timeout: 0 }))
            // The posted message can draw before the composer takes its cleared draft back: wait for it, bounded.
            yield* Effect.promise(() =>
              page
                .waitForFunction(selector => document.querySelector<HTMLTextAreaElement>(selector)?.value === '', field, { timeout: 5_000 })
                .catch(() => undefined),
            )
            assert.strictEqual(yield* Effect.promise(() => page.locator(field).inputValue()), '', 'the composer empties once the message is sent')
            yield* Effect.promise(() => page.close())
          }
          assert.deepStrictEqual(pageErrors, [])
        }).pipe(Effect.scoped),
      // Boots the dev server (Vite + runtime) and Chromium, then opens a thread and types a mention in two viewports.
      90_000,
    )
  })
})
