import { assert, describe, it } from '@effect/vitest'
import { desktop, paletteRow, platform, servedSession, shootInto } from '@notrecode/web-plugin/testing'
import type { Page } from '@playwright/test'
import { Effect, Path, Schema } from 'effect'

const Created = Schema.fromJsonString(Schema.Struct({ id: Schema.String }))

/**
 * Following somebody onto a board (slice 4b): Lee works on one board of a thread shared with Sam while Sam's boards
 * panel shows another. Sam follows Lee: Sam's open boards panel shows Lee's board and follows Lee's view there, and no
 * panel opens for it (D2). On a phone the board stays out of sight while following (^pgphn4vw). A real `notre serve`
 * with presence on. Pictures under `plugins/whiteboard/artifacts/` with `NOTRECODE_SCREENSHOTS=1`.
 */

const waitFor = (page: Page, selector: string, state: 'visible' | 'attached' = 'visible') =>
  Effect.promise(() => page.locator(selector).first().waitFor({ state, timeout: 60_000 }))

/** Signs in, shows the thread and opens the boards panel beside it from the palette and the pane menu, with `board` open. */
const openBeside = (page: Page, link: string, thread: string, board: string) =>
  Effect.gen(function* () {
    yield* Effect.promise(() => page.goto(link))
    yield* waitFor(page, '#connection[data-status="connected"]', 'attached')
    yield* Effect.promise(() => page.goto(new URL(`/?panel=p1&view=thread&thread=${thread}`, link).href))
    yield* waitFor(page, '#messages')
    yield* paletteRow({ page, query: 'Open Whiteboards', value: 'action:panel.open:whiteboard' })
    // It opens as a tab of the thread's group: the pane menu's Split right puts it beside the thread.
    yield* waitFor(page, '[data-board-action="open"]')
    yield* Effect.promise(() => page.locator('[data-wb-center] [data-wb-menu]').first().click())
    yield* Effect.promise(() => page.locator('[data-wb-center] [data-wb-action="splitRight"]').first().click())
    yield* waitFor(page, '#messages')
    yield* waitFor(page, `[data-board="${board}"] [data-board-action="open"]`)
    yield* Effect.promise(() => page.locator(`[data-board="${board}"] [data-board-action="open"]`).first().click())
    yield* waitFor(page, `[data-board-open="${board}"] [data-board-canvas] canvas`)
  })

/** Follows `who` from the thread header's people list, as a person does: the stack, then their row. */
const followFromHeader = (page: Page, who: string) =>
  Effect.gen(function* () {
    yield* waitFor(page, `[data-presence="watching"] [data-watcher="${who}"]`)
    yield* Effect.promise(() => page.locator('#presence-chip').first().click())
    yield* waitFor(page, `[data-follow="${who}"]`)
    yield* Effect.promise(() => page.locator(`[data-follow="${who}"]`).first().click())
  })

describe('web: following somebody onto a board', () => {
  it.layer(platform, { excludeTestServices: true })(it => {
    it.effect(
      'the open boards panel shows the board of the person followed and follows their view, at 1280 px',
      () =>
        Effect.gen(function* () {
          const path = yield* Path.Path
          const shoot = shootInto({ directory: path.resolve(import.meta.dirname, '..', 'artifacts') })
          const { call, loginLink, open, pageErrors } = yield* servedSession({
            guests: ['mate'],
            plugins: {
              whiteboard: { enabled: true, config: {} },
              'shared-panels': { enabled: true, config: {} },
              presence: { enabled: true, config: {} },
            },
          })
          yield* call('owner', 'participants.set', { name: 'Sam' })
          yield* call('mate', 'participants.set', { name: 'Lee' })
          const thread = Schema.decodeUnknownSync(Created)(yield* call('owner', 'threads.create', { title: 'Login' })).id
          yield* call('owner', 'threads.share', { thread, with: 'mate' })
          yield* call('owner', 'messages.send', { thread, parts: [{ _tag: 'Text', text: 'Two boards: the login flow and the sign-up form.' }] })
          const created = (title: string, shapes: ReadonlyArray<Schema.Json>) =>
            Effect.map(call('owner', 'whiteboard.create', { thread, title, shapes }), text => Schema.decodeUnknownSync(Created)(text).id)
          const login = yield* created('Login flow', [
            { kind: 'rectangle', id: 'client', text: 'Client' },
            { kind: 'rectangle', id: 'server', text: 'Server' },
            { kind: 'arrow', from: 'client', to: 'server' },
          ])
          const signUp = yield* created('Sign-up form', [
            { kind: 'rectangle', id: 'email', text: 'Email' },
            { kind: 'rectangle', id: 'password', text: 'Password' },
            { kind: 'rectangle', id: 'submit', text: 'Create account' },
          ])

          // Lee works on the sign-up board beside the thread: a press on it makes it the place Lee's heartbeat names.
          const lee = yield* open(desktop, 'lee desktop')
          yield* openBeside(lee, yield* loginLink('mate'), thread, signUp)
          const canvas = lee.locator(`[data-board-open="${signUp}"] [data-board-canvas]`)
          const box = yield* Effect.promise(() => canvas.boundingBox())
          assert.isNotNull(box)
          if (box === null) return
          yield* Effect.promise(() => lee.mouse.click(box.x + box.width / 2, box.y + box.height / 2))
          yield* Effect.promise(() => lee.mouse.move(box.x + box.width / 2 + 40, box.y + box.height / 2 + 30, { steps: 8 }))

          // Sam has the login board open beside the thread, then follows Lee.
          const sam = yield* open(desktop, 'sam desktop')
          yield* openBeside(sam, yield* loginLink('owner'), thread, login)
          yield* shoot(sam, 'wb-follow-desktop-01-before.png')
          const panels = yield* Effect.promise(() => sam.locator('[data-board-open]').count())
          yield* followFromHeader(sam, 'mate')

          // Sam's panel shows Lee's board, and the editor follows Lee's view there.
          yield* waitFor(sam, `[data-board-open="${signUp}"] [data-board-canvas] canvas`)
          yield* Effect.promise(() =>
            sam
              .locator(`[data-board-open="${signUp}"] [data-board-following="Lee"]`)
              .first()
              .waitFor({ state: 'attached', timeout: 30_000 })
              .catch(async (error: unknown) => {
                // What the page knew, so a red says which link of the chain broke.
                const seen = await sam.evaluate(() => ({
                  html: [...document.documentElement.attributes].filter(each => each.name.startsWith('data-follow')).map(each => `${each.name}=${each.value}`),
                  canvas: [...(document.querySelector('[data-board-canvas]')?.attributes ?? [])].map(each => `${each.name}=${each.value}`),
                  people: [...document.querySelectorAll('.excalidraw .UserList__wrapper [title], .excalidraw .Avatar')].map(
                    each => each.getAttribute('title') ?? each.textContent,
                  ),
                }))
                throw new Error(`not following Lee on the board: ${JSON.stringify(seen)}`, { cause: error })
              }),
          )
          assert.strictEqual(yield* Effect.promise(() => sam.locator('[data-board-open]').count()), panels, 'no boards panel opened for it (D2)')
          yield* waitFor(sam, '[data-wb-tab]:has-text("Sign-up form")')
          yield* shoot(sam, 'wb-follow-desktop-02-following.png')

          assert.deepStrictEqual([...pageErrors], [])
        }),
      300_000,
    )
  })
})
