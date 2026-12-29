import { assert, describe, it } from '@effect/vitest'
import { expect, type Page, type WebSocketRoute } from '@playwright/test'
import { Console, Effect, FileSystem, Path } from 'effect'
import {
  composerValue,
  fill,
  notreCli,
  onFrames,
  openSession,
  platform,
  press,
  seeGone,
  seeText,
  seeVisible,
  type Viewport,
} from '@notrecode/web-plugin/testing'

/**
 * The message that starts a turn, on a server that is connected and says nothing (owner 2026-12-24: "i have actually no
 * idea if they were properly sent"). It says "Not confirmed" after a while, can be taken back, is there after a reload,
 * and is posted once however often it is sent: first the message that makes a thread, then the next one in that thread.
 *
 * `NOTRECODE_SCREENSHOTS=1` writes `first-message-kept/{desktop,phone}-0{1-new-thread,2-taken-back,3-in-thread,4-reloaded,5-uploading,6-offline,7-stalled}.png`.
 */

const viewports: ReadonlyArray<Viewport> = [
  { name: 'desktop', width: 1280, height: 800 },
  { name: 'phone', width: 390, height: 844, touch: true },
]

const first = 'fix the login page'
const next = 'now check the logout'
const withPictures = 'look at these two'
const unwanted = 'and delete the old tests'
/** Past the ten seconds a message says "Sending…", short of the page's own check that the connection is alive. */
const late = 11_000

/** What the connection swallows: calls of the `silent` operations never arrive; `deaf` drops every answer. */
interface Wire {
  silent: ReadonlyArray<string>
  deaf: boolean
  swallowed: number
  /** Dropped answers that name the first message: the server has it. */
  unheard: number
  /** Files on a slow uplink: each stored one waits here until the test lets it through. */
  uploads: Array<() => void> | null
  /** The network is gone: open connections close, and new ones are refused. */
  cut: boolean
  readonly links: Set<WebSocketRoute>
  /** The page's own checks that its connection is alive, still without an answer. */
  pings: number
}

const route = (page: Page, wire: Wire) =>
  Effect.promise(() =>
    page.context().routeWebSocket(
      () => true,
      (ws: WebSocketRoute) => {
        if (wire.cut && !ws.protocols().includes('vite-hmr')) {
          void ws.close()
          return
        }
        const server = ws.connectToServer()
        if (ws.protocols().includes('vite-hmr')) return
        wire.links.add(ws)
        ws.onMessage(message => {
          if (String(message).includes('"_tag":"Ping"')) wire.pings++
          if (wire.uploads !== null && String(message).includes('"operation":"artifacts.put"')) wire.uploads.push(() => server.send(message))
          else if (wire.silent.some(operation => String(message).includes(`"operation":"${operation}"`))) wire.swallowed++
          else server.send(message)
        })
        onFrames(server, message => {
          if (String(message).includes('"_tag":"Pong"')) wire.pings--
          if (!wire.deaf) ws.send(message)
          else if (String(message).includes(first)) wire.unheard++
        })
      },
    ),
  )

const holds = <E, R>(wait: Effect.Effect<unknown, E, R>) =>
  wait.pipe(
    Effect.as(true),
    Effect.catchCause(() => Effect.succeed(false)),
  )

/** How often the timeline draws the text. */
const inThread = (page: Page, text: string) => Effect.promise(() => page.locator('#messages [data-turn="user"]', { hasText: text }).count())

const row = '#messages [data-turn="user"]'
const box = '#message-draft'

describe('web: the first message on a silent server', () => {
  it.layer(platform, { excludeTestServices: true })(it => {
    it.effect.each(viewports)(
      '$name: says it is not confirmed, comes back into the box, survives a reload, and is posted once',
      viewport =>
        Effect.gen(function* () {
          const path = yield* Path.Path
          const fs = yield* FileSystem.FileSystem
          const project = path.resolve(import.meta.dirname, '..')
          yield* fs.makeDirectory(path.join(project, 'artifacts', 'first-message-kept'), { recursive: true })
          const script = JSON.stringify([
            { text: ['The login page is fixed.'] },
            { text: ['The logout works.'] },
            { text: ['Both pictures show it.'] },
            { text: ['One turn too many.'] },
          ])
          const { home, open, pageErrors, paths } = yield* openSession(script, { devArgs: ['--project', project], artifacts: path.join(project, 'artifacts') })
          const page = yield* open(viewport)
          const wire: Wire = { silent: [], deaf: false, swallowed: 0, unheard: 0, uploads: null, cut: false, links: new Set(), pings: 0 }
          yield* route(page, wire)
          yield* Effect.promise(() => page.clock.install())
          const reload = Effect.promise(() => page.reload()).pipe(Effect.andThen(seeVisible(page, box, 30_000)))
          yield* reload

          const faults: Array<string> = []
          /** Every step is looked at, so one run says all that is wrong. */
          const check = Effect.fnUntraced(function* (step: string, held: boolean) {
            yield* Console.log(`first-message-kept ${viewport.name}: ${step}: ${held ? 'yes' : 'NO'}`)
            if (!held) faults.push(step)
          })
          const shoot = (name: string) => paths.shoot(page, `first-message-kept/${viewport.name}-${name}.png`)
          const sees = (selector: string) => holds(seeVisible(page, selector, 8_000))
          const presses = (selector: string) => holds(Effect.promise(() => page.locator(selector).first().click({ timeout: 8_000 })))
          const swallows = (count: number) =>
            // On a busy host the code that makes the call can take a while to load.
            Effect.promise(() => expect.poll(() => wire.swallowed, { timeout: 30_000 }).toBe(count))
          const later = Effect.promise(() => page.clock.fastForward(late))
          const holdsWords = holds(
            Effect.promise(() => expect.poll(async () => (await composerValue(page.locator(box))).trim(), { timeout: 8_000 }).toBe(first)),
          )
          /** A message sent before the turn is over would wait in the queue instead of starting one. */
          const idle = seeGone(page, '#interrupt[aria-label="Stop"]')
          const sent = (text: string) => fill(page, box, text).pipe(Effect.andThen(press(page, box, 'Enter')))

          // A new thread the server never answers.
          wire.silent = ['threads.create']
          yield* sent(first)
          yield* check('the message shows at once', yield* sees(`${row}:has-text("${first}"):has-text("Sending…")`))
          yield* swallows(1)
          yield* later
          yield* check('it says nobody confirmed it', yield* sees(`${row}:has-text("Not confirmed")`))
          yield* shoot('01-new-thread')
          yield* check('Edit is there', yield* presses(`${row} [data-part="take-back"]`))
          yield* check('its words are back in the box', yield* holdsWords)
          yield* check('the page says the server may have it', yield* sees('[role="status"]:has-text("will not post it twice")'))
          yield* check('and the thread no longer shows it', (yield* inThread(page, first)) === 0)
          yield* shoot('02-taken-back')

          // This time the server makes the thread, and the page never hears of it before it is reloaded.
          wire.silent = []
          wire.deaf = true
          yield* press(page, box, 'Enter')
          yield* Effect.promise(() => expect.poll(() => wire.unheard, { timeout: 30_000 }).toBeGreaterThan(0))
          // Send again while the server still says nothing: it has the thread already, and hears of it a second time.
          yield* later
          wire.unheard = 0
          yield* check('Send again is on the new message', yield* presses(`${row} [data-part="send-again"]`))
          yield* Effect.promise(() => expect.poll(() => wire.unheard, { timeout: 30_000 }).toBeGreaterThan(0))
          wire.deaf = false
          yield* reload
          yield* check('after a reload its words are in the box', yield* holdsWords)
          const threadsMade = notreCli(home, ['threads', 'list', '--json']).pipe(
            Effect.map(output => [...output.matchAll(/"title":\s*"([^"]*)"/gu)].filter(([, title]) => title === first).length),
          )
          const made = yield* threadsMade
          yield* check('sent twice, the server made one thread', made === 1)
          yield* press(page, box, 'Enter')
          yield* check('its turn runs', yield* holds(seeText(page, '#messages', 'The login page is fixed.')))
          yield* check('no second thread was made', (yield* threadsMade) === 1)
          yield* check('the message is there once', (yield* inThread(page, first)) === 1)

          // The next message in that thread, which has no turn to join.
          yield* idle
          wire.silent = ['agent.prompt']
          wire.swallowed = 0
          yield* sent(next)
          yield* swallows(1)
          yield* later
          yield* check('the next one says nobody confirmed it', yield* sees(`${row}:has-text("${next}"):has-text("Not confirmed")`))
          yield* shoot('03-in-thread')
          yield* reload
          yield* check('after a reload it is still on the page', yield* sees(`[data-part="queue"]:has-text("${next}")`))
          yield* check('and says so', yield* sees('[data-part="queue"]:has-text("Not confirmed")'))
          yield* shoot('04-reloaded')
          wire.silent = []
          yield* check('Send again is there', yield* presses('[data-part="queue"] [data-queue-action="send-unconfirmed"]'))
          yield* check('its turn runs too', yield* holds(seeText(page, '#messages', 'The logout works.')))
          yield* check('it is there once', (yield* inThread(page, next)) === 1)
          yield* check('and waits nowhere', yield* holds(seeGone(page, `[data-part="queue"]:has-text("${next}")`)))

          // Two pictures on a slow uplink.
          yield* idle
          const uploads: Array<() => void> = []
          wire.uploads = uploads
          const picture = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64')
          const chooser = page.waitForEvent('filechooser')
          yield* Effect.promise(() => page.locator('#attach').click())
          yield* Effect.promise(() => page.locator('[data-mention="command"]', { hasText: '/file' }).click())
          yield* Effect.promise(async () =>
            (await chooser).setFiles(['before.png', 'after.png'].map(name => ({ name, mimeType: 'image/png', buffer: picture }))),
          )
          const attached = page.locator('#attachment-tray [data-part="pending-file"] img')
          yield* check('both pictures are in the composer', yield* holds(Effect.promise(() => expect.poll(() => attached.count(), { timeout: 8_000 }).toBe(2))))
          yield* sent(withPictures)
          yield* Effect.promise(() => expect.poll(() => uploads.length, { timeout: 30_000 }).toBe(2))
          yield* later
          const slowRow = `${row}:has-text("${withPictures}")`
          yield* check('after ten seconds it still says it uploads', yield* sees(`${slowRow}:has-text("Uploading 1 of 2")`))
          uploads[0]?.()
          yield* check('and counts the first one', yield* sees(`${slowRow}:has-text("Uploading 2 of 2")`))
          yield* check('it does not offer Send again', !(yield* Effect.promise(() => page.locator(`${slowRow} [data-part="send-again"]`).isVisible())))
          yield* shoot('05-uploading')

          // The network goes: the page says so instead of a number that stands still, and goes on by itself.
          wire.cut = true
          for (const link of wire.links) yield* Effect.promise(() => link.close())
          wire.links.clear()
          yield* check('offline, it says at once that it waits', yield* sees(`${slowRow}:has-text("Waiting for the connection…")`))
          yield* shoot('06-offline')
          wire.cut = false
          yield* check(
            'it goes on by itself once the connection is back',
            yield* holds(Effect.promise(() => expect.poll(() => uploads.length, { timeout: 30_000 }).toBe(3))),
          )
          yield* check('and says how far it is', yield* sees(`${slowRow}:has-text("Uploading 2 of 2")`))

          // The server is there and never answers the second one.
          // A second at a time, each check of the connection answered before the next: a jump would drop a live connection.
          wire.pings = 0
          for (let second = 0; second < 33; second++) {
            yield* Effect.promise(() => page.clock.fastForward(1_000))
            yield* Effect.promise(() => expect.poll(() => wire.pings, { timeout: 15_000 }).toBeLessThanOrEqual(0))
          }
          yield* check('thirty seconds without a file say nobody confirmed it', yield* sees(`${slowRow}:has-text("Not confirmed")`))
          yield* shoot('07-stalled')
          wire.uploads = null
          yield* check('Send again is on it', yield* presses(`${slowRow} [data-part="send-again"]`))
          // The files that stood still arrive after all, behind the ones sent again.
          for (const send of uploads.slice(1)) send()
          yield* check('its turn runs once they are up', yield* holds(seeText(page, '#messages', 'Both pictures show it.')))
          yield* check('it is there once', (yield* inThread(page, withPictures)) === 1)

          // One the person no longer wants.
          yield* idle
          wire.silent = ['agent.prompt']
          wire.swallowed = 0
          yield* sent(unwanted)
          yield* swallows(1)
          yield* check('Delete is there before any answer', yield* presses(`${row}:has-text("${unwanted}") [data-part="discard"]`))
          yield* check('it is gone', yield* holds(seeGone(page, `${row}:has-text("${unwanted}")`)))
          wire.silent = []
          yield* reload
          yield* check('the thread is back', yield* holds(seeText(page, '#messages', 'The logout works.')))
          yield* check(
            'and stays without it',
            (yield* inThread(page, unwanted)) === 0 && !(yield* Effect.promise(() => page.locator('[data-part="queue"]', { hasText: unwanted }).isVisible())),
          )

          assert.deepStrictEqual(faults, [])
          assert.deepStrictEqual(pageErrors, [], 'no page errors')
        }).pipe(Effect.scoped),
      // Justified: one dev server and Chromium, then four reloads and three calls that are never answered.
      180_000,
    )
  })
})
