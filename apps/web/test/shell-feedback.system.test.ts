import { assert, describe, it } from '@effect/vitest'
import type { Page, WebSocketRoute } from '@playwright/test'
import { Effect } from 'effect'
import { openSession, platform, pressKey, seeAttached, seeVisible, type Viewport } from './dev-session.ts'

/**
 * The shell says what the connection is doing, once, and gives the focus back where the person left it (plan: WW6).
 *
 * The rail's dot is a colour nobody reads from across a room, and it says nothing about what a drop costs; the strip
 * under the panel header says it in words, once, and stays away while the connection is up. Opening Commands from a
 * panel button and closing it with Escape used to land the caret in the composer whatever the person was doing.
 *
 * Red-first: before the change a dropped connection drew no `#connection-notice` at all, and Escape after opening the
 * palette from the panel's Commands button left `document.activeElement` on `#message-draft`.
 */
const desktop: Viewport = { name: 'desktop-light', width: 1280, height: 800, colorScheme: 'light' }
const title = 'Feedback thread'
const draft = 'Kept across the drop'

const ready = (page: Page) => Effect.promise(() => page.locator('#thread-view [data-wb-root]:not([data-wb-loading])').waitFor({ timeout: 0 }))

const waitFocused = (page: Page, id: string) =>
  Effect.promise(() => page.waitForFunction(expected => document.activeElement?.id === expected, id, { timeout: 5_000 }))

/**
 * The page's own socket, cut the way a network cuts it. Playwright's offline switch leaves a socket that is already open
 * alone, so the route proxies the real one and, while it is down, closes every socket the transport dials: the client
 * sees its reader end, marks the page reconnecting, and keeps dialling until the test lets it back — the server never
 * sees a connection in between, so the status does not flap.
 */
interface SocketCut {
  down: boolean
  client: WebSocketRoute | undefined
}

const cut: SocketCut = { down: false, client: undefined }

const routesSockets = (page: Page) =>
  Effect.promise(() =>
    page.routeWebSocket(
      () => true,
      ws => {
        // Vite's own live-reload socket shares the page's origin: only the kernel's is cut, or the page would reload.
        if (ws.protocols().includes('vite-hmr')) {
          ws.connectToServer()
          return
        }
        if (cut.down) {
          void ws.close({ code: 1011, reason: 'the network is down' })
          return
        }
        cut.client = ws
        ws.connectToServer()
      },
    ),
  )

const disconnect = (page: Page, down: boolean) =>
  Effect.promise(async () => {
    cut.down = down
    if (down) await cut.client?.close({ code: 1011, reason: 'the network is down' })
  })

describe('the shell across a dropped connection and around the palette', () => {
  it.layer(platform, { excludeTestServices: true })(it => {
    it.effect(
      'a drop draws one strip saying what stays, keeps the draft and the thread, and a palette opened elsewhere gives the focus back',
      () =>
        Effect.gen(function* () {
          const { paths, open, pageErrors } = yield* openSession(JSON.stringify([{ text: ['Done.'] }]))
          const page = yield* open(desktop)
          // Routing is in place before the page the test works on boots, so its own socket is the routed one.
          yield* routesSockets(page)
          yield* Effect.promise(() => page.reload())
          yield* ready(page)
          yield* Effect.promise(async () => {
            await page.locator('#message-draft').fill(title)
            await page.locator('#message-draft').press('Enter')
            await page.getByText('Done.').first().waitFor({ timeout: 30_000 })
          })

          // The focus the palette came from: the panel's own Commands button, and the composer the person types in.
          yield* Effect.promise(() => page.locator('#open-palette').first().click())
          yield* seeVisible(page, '#palette-input')
          yield* pressKey(page, 'Escape')
          yield* Effect.promise(() => page.locator('#palette-layer').waitFor({ state: 'detached', timeout: 5_000 }))
          yield* waitFocused(page, 'open-palette')
          yield* Effect.promise(() => page.locator('#message-draft').first().focus())
          yield* pressKey(page, 'ControlOrMeta+k')
          yield* seeVisible(page, '#palette-input')
          yield* pressKey(page, 'Escape')
          yield* Effect.promise(() => page.locator('#palette-layer').waitFor({ state: 'detached', timeout: 5_000 }))
          yield* waitFocused(page, 'message-draft')

          // What the person typed and what the thread answered, before the connection drops.
          yield* Effect.promise(() => page.locator('#message-draft').fill(draft))
          const answered = yield* Effect.promise(() => page.getByText('Done.').count())
          yield* paths.shoot(page, 'shell-feedback-00-connected.png')

          assert.isDefined(cut.client, "the routed socket is the page's own")
          yield* disconnect(page, true)
          yield* Effect.promise(() => page.locator('#connection:not([data-status="connected"])').waitFor({ state: 'attached', timeout: 15_000 }))
          yield* seeVisible(page, '#connection-notice')
          assert.strictEqual(yield* Effect.promise(() => page.locator('#connection-notice').count()), 1, 'one strip, not one per surface')
          const shown = yield* Effect.promise(() => page.locator('#connection-notice').innerText())
          assert.match(shown, /Reconnect|reconnect/u, `the strip names the way back: ${shown}`)
          assert.match(shown, /stay/u, `the strip says what stays: ${shown}`)
          // Nothing is thrown away and nothing is sent on its own.
          assert.strictEqual(yield* Effect.promise(() => page.locator('#message-draft').inputValue()), draft, 'the draft stays')
          assert.strictEqual(yield* Effect.promise(() => page.getByText('Done.').count()), answered, 'the thread stays')
          yield* paths.shoot(page, 'shell-feedback-01-offline.png')

          // The network comes back; the transport dials again on its own and the strip goes away when it is connected.
          yield* disconnect(page, false)
          yield* seeAttached(page, '#connection[data-status="connected"]')
          yield* Effect.promise(() => page.locator('#connection-notice').waitFor({ state: 'detached', timeout: 20_000 }))
          assert.strictEqual(yield* Effect.promise(() => page.locator('#message-draft').inputValue()), draft, 'the draft survived the reconnect')
          assert.strictEqual(yield* Effect.promise(() => page.getByText(draft).count()), 0, 'nothing was sent on its own')
          yield* paths.shoot(page, 'shell-feedback-02-back.png')

          assert.deepStrictEqual(pageErrors, [], 'no page errors')
          yield* Effect.promise(() => page.close())
        }).pipe(Effect.scoped),
      // One dev process and one Chromium page: a boot, a reload, and a drop the transport recovers from.
      60_000,
    )
  })
})
