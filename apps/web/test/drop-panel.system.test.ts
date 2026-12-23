import { assert, describe, it } from '@effect/vitest'
import type { Page } from '@playwright/test'
import { Effect, Schema } from 'effect'
import { paletteRow, platform, seeText, seeVisible, type Viewport } from '@notrecode/web-testing'
import { liveTimeout } from '@notrecode/web-testing/live'
import { openLiveSession } from './fixtures/live-app.ts'

/**
 * The Drops panel on the real app, at 1280 and 390 px: two people, one installation. The owner sends a text drop
 * through the app's own door (`drop.send`, authorized by a thread the guest may read); the guest's page then opens
 * the panel from the palette, sees the row in its inbox, opens it and reads the text — and declines it, which clears the
 * payload and leaves the row as the record. The owner's own panel lists the same drop in Sent, where the only action is
 * Revoke.
 *
 * ⌘K opens the panel: a plugin-contributed kind is opened through the generic panel opener, and its island code is
 * fetched only then (nothing of it is in the page's entry chunk).
 *
 * The 44 px targets of a phone's row are in `card-boxes.system.test.ts`.
 *
 * Screenshots under `apps/web/artifacts/` (desktop and phone) with `NOTRECODE_SCREENSHOTS=1`.
 */

const viewports: ReadonlyArray<Viewport> = [
  { name: 'desktop', width: 1280, height: 900 },
  { name: 'phone', width: 390, height: 844, touch: true },
]

/** The second browser participant this session serves a token for: the guest who receives the drop. */
const guest = 'guest'

type Invoke = (operation: string, input: Schema.Json) => Effect.Effect<unknown, unknown>

const Created = Schema.Struct({ id: Schema.String })
const Sent = Schema.Struct({ drop: Schema.Struct({ id: Schema.String }) })

/** A thread the guest may read: the thread is what authorizes the send, so a drop to them is a real participant drop. */
const threadForGuest = (invoke: Invoke) =>
  Effect.gen(function* () {
    const { id: thread } = Schema.decodeUnknownSync(Created)(yield* invoke('threads.create', { title: 'Drop proof' }))
    yield* invoke('threads.share', { thread, with: guest, rights: ['read', 'queue'] })

    return thread
  })

/** One text drop from the owner to the guest, through `drop.send`: the payload never travels in a URL or a page. */
const sendText = (invoke: Invoke, options: { readonly thread: string; readonly text: string }) =>
  Effect.map(
    invoke('drop.send', {
      target: { kind: 'participant', thread: options.thread, participant: guest },
      payload: { kind: 'text', text: options.text },
      note: 'for the panel proof',
    }),
    sent => Schema.decodeUnknownSync(Sent)(sent).drop.id,
  )

/** The panel, from the palette: a plugin-contributed kind is opened through the generic panel opener. */
const openDrops = (page: Page) =>
  Effect.gen(function* () {
    yield* paletteRow({ page, query: 'Open Drops', value: 'action:panel.open:drop' })
    yield* seeVisible(page, '#drop-panel', 60_000)
  })

const inDrop = (id: string) => `#drop-list [data-drop="${id}"]`

const clickOn = (page: Page, selector: string) => Effect.promise(() => page.locator(selector).first().click())

describe('Drops panel', () => {
  it.layer(platform, { excludeTestServices: true })(it => {
    it.effect(
      'a drop the owner sends arrives in the guest inbox, opens as its text, and declines from the phone panel',
      () =>
        Effect.gen(function* () {
          const { paths, open, pageErrors, invoke } = yield* openLiveSession('[]', {
            devArgs: ['--token', 'web-test-owner'],
            // `drop` is off by default and requires `members`; the guest's own server token makes the second browser them.
            env: {
              NOTRECODE_WEB_ENABLE: 'drop,members',
              NOTRECODE_WEB_SECOND_PARTICIPANT: guest,
              NOTRECODE_WEB_SECOND_TOKEN: 'web-test-guest',
            },
          })

          const thread = yield* threadForGuest(invoke)

          for (const viewport of viewports) {
            const text = `the ${viewport.name} staging token is hunter2`

            // The owner sends it and then reads its own Sent box: one drop, two panels, two people.
            const owner = yield* open(viewport)
            const id = yield* sendText(invoke, { thread, text })
            yield* openDrops(owner)
            yield* clickOn(owner, '#drop-panel [data-drop-box="outbox"]')
            yield* seeVisible(owner, inDrop(id))
            assert.isNotEmpty(
              yield* Effect.promise(() => owner.locator(`${inDrop(id)} [data-drop-action="revoke"]`).allTextContents()),
              'the sender may revoke a drop it sent',
            )
            yield* paths.shoot(owner, `${viewport.name}-drop-03-sent.png`)

            const guestPage = yield* open(viewport, { as: guest })
            yield* openDrops(guestPage)
            // The inbox lists what arrived, without a reload: the panel follows drop.watch while it is drawn.
            yield* seeVisible(guestPage, inDrop(id))
            yield* seeVisible(guestPage, `${inDrop(id)} [data-drop-action="open"]`)
            yield* paths.shoot(guestPage, `${viewport.name}-drop-01-inbox.png`)

            yield* clickOn(guestPage, `${inDrop(id)} [data-drop-action="open"]`)
            // The opened drop is its own detail below the list, and a text draws as it arrived.
            yield* seeVisible(guestPage, `[data-drop-detail="${id}"] [data-drop-text]`)
            const shown = yield* Effect.promise(() => guestPage.locator(`[data-drop-detail="${id}"] [data-drop-text]`).innerText())
            assert.strictEqual(shown, text, 'the open drop is the text the owner sent')
            yield* paths.shoot(guestPage, `${viewport.name}-drop-02-opened.png`)

            // Decline clears the payload and says the row stays: the record outlives the item.
            yield* clickOn(guestPage, `${inDrop(id)} [data-drop-action="decline"]`)
            yield* seeText(guestPage, '#drop-notice', 'Declined: the payload is gone, the row stays as a record.')
            yield* seeVisible(guestPage, `${inDrop(id)} [data-drop-status="declined"]`)
          }

          assert.deepStrictEqual(pageErrors, [])
        }).pipe(Effect.scoped),
      liveTimeout,
    )
  })
})
