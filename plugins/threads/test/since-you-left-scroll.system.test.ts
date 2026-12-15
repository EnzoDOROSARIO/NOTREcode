import { assert, describe, it } from '@effect/vitest'
import { invokeOperation } from '@notrecode/kernel-test/child'
import type { Page, WebSocketRoute } from '@playwright/test'
import { Effect, Schedule, Schema } from 'effect'
import { notreCli, openSession, platform, seeAttached, seeText, seeVisible, type Viewport } from '@notrecode/web-plugin/testing'

/**
 * A "Since you left" line drawn while the thread stays open (the reader came back to the tab after a long absence) does
 * not end the timeline: the reader scrolls on above it, to what they had read and to the pages before it, as after a
 * reload (owner 2026-12-15: the line became the limit of the scroll until the page was refreshed). A background tab
 * loses its socket; the redialed watch resumes from its cursor, and its snapshot used to reset the page cursor the
 * loaded rows read older pages from, so nothing before the cached rows was ever read again.
 */

const desktop: Viewport = { name: 'desktop', width: 1280, height: 800 }

const turns = 120

const human = { id: 'local', kind: 'human', installation: null } as const
const agent = { id: 'agent', kind: 'agent', installation: null } as const

/** A `threads.export` document: turn `n` is a person's question and an answer, a minute apart. */
const exported = (now: number) => {
  const start = now - turns * 2 * 60_000
  const message = (turn: number, author: typeof human | typeof agent, text: string) => ({
    id: `${author.id}${turn}`,
    thread: 'long',
    seq: turn * 2 + (author === human ? 1 : 2),
    parts: [{ _tag: 'Text', text }],
    author,
    onBehalfOf: null,
    correlationId: `${author.id}${turn}`,
    at: start + turn * 2 * 60_000 + (author === human ? 0 : 60_000),
  })
  return {
    format: 'notrecode.threads.export',
    version: 1,
    exportedAt: now,
    thread: {
      id: 'long',
      title: 'A long thread',
      project: null,
      createdBy: human,
      createdAt: start,
      updatedAt: now,
      archivedAt: null,
      forkedFrom: null,
      importedFrom: null,
    },
    messages: Array.from({ length: turns }, (_, turn) => [
      message(turn, human, `Question ${turn + 1}: what changed in step ${turn + 1}?`),
      message(turn, agent, `Answer ${turn + 1}: step ${turn + 1} renamed a helper and the tests still pass.`),
    ]).flat(),
  }
}

const Imported = Schema.fromJsonString(Schema.Struct({ id: Schema.String }))
const Seen = Schema.Struct({ seq: Schema.Number })
const Newest = Schema.Struct({ messages: Schema.Array(Schema.Struct({ seq: Schema.Number })) })

/** A tab the person switched away from: the page reads hidden and is told so, as Chromium does for a background tab. */
const setVisibility = (page: Page, state: 'hidden' | 'visible') =>
  Effect.promise(() =>
    page.evaluate(next => {
      Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => next })
      Object.defineProperty(document, 'hidden', { configurable: true, get: () => next === 'hidden' })
      document.dispatchEvent(new Event('visibilitychange'))
    }, state),
  )

/** How far the "Since you left" line sits below the scroll box's top, in px (negative: scrolled past above). */
const lineOffset = (page: Page) =>
  Effect.promise(() =>
    page.evaluate(() => {
      const scroller = document.querySelector<HTMLElement>('[id^="thread-scroll"]')
      const line = document.querySelector('[data-part="since"]')
      if (scroller === null || line === null) return null
      return line.getBoundingClientRect().top - scroller.getBoundingClientRect().top
    }),
  )

describe('web: scrolling above a "Since you left" line drawn while the thread is open', () => {
  it.layer(platform, { excludeTestServices: true })(it => {
    it.effect(
      "after the socket redials while away, the reader wheels up past the line to the thread's first message",
      () =>
        Effect.gen(function* () {
          const { open, pageErrors, home } = yield* openSession(JSON.stringify([{ text: ['Answered while you were away.'] }]))
          const page = yield* open(desktop)
          // The thread's last turn ended just now, so housekeeping leaves it open.
          // oxlint-disable-next-line notrecode/no-wall-clock-in-tests, no-restricted-properties -- runs inside the page, where WallClock is not loaded; the clock the server dates the thread's idleness by
          const now = yield* Effect.promise(() => page.evaluate(() => Date.now()))
          const imported = yield* Schema.decodeEffect(Imported)(
            yield* notreCli(home, ['ops', 'run', 'threads.import', JSON.stringify({ document: exported(now), asNew: true }), '--json']),
          )
          // The reader had read the thread to its end before: it opens with no line.
          yield* notreCli(home, ['ops', 'run', 'threads.see', JSON.stringify({ thread: imported.id, seq: turns * 2 }), '--json'])
          const sockets: Array<WebSocketRoute> = []
          yield* Effect.promise(() =>
            page.routeWebSocket(
              () => true,
              (ws: WebSocketRoute) => {
                const server = ws.connectToServer()
                if (ws.protocols().includes('vite-hmr')) return
                sockets.push(ws)
                ws.onMessage(message => server.send(message))
                server.onMessage(message => ws.send(message))
              },
            ),
          )
          yield* Effect.promise(() => page.goto(`${page.url().split('?')[0] ?? ''}?thread=${encodeURIComponent(imported.id)}`))
          yield* seeVisible(page, `#messages [data-turn="agent"]:has-text("Answer ${turns}:")`, 15_000)
          yield* seeAttached(page, '[id^="thread-scroll"][data-seen="read"]')

          const server = yield* Effect.promise(() => page.locator('meta[name="notrecode-server"]').getAttribute('content'))
          const token = yield* Effect.promise(() => page.locator('meta[name="notrecode-token"]').getAttribute('content'))
          if (server === null || token === null) return assert.fail('the page carries its transport URL and token')
          const invoke = (operation: string, input: Schema.Json) => invokeOperation({ server, token, operation, input })
          const thread = imported.id
          const newest = invoke('messages.list', { thread, order: 'desc', limit: 1 }).pipe(
            Effect.flatMap(body => Schema.decodeUnknownEffect(Schema.fromJsonString(Newest))(body)),
            Effect.map(listed => listed.messages[0]?.seq ?? 0),
          )
          const seen = invoke('threads.seen', { thread }).pipe(
            Effect.flatMap(body => Schema.decodeUnknownEffect(Schema.fromJsonString(Seen))(body)),
            Effect.map(place => place.seq),
          )
          const top = yield* newest
          yield* seen.pipe(Effect.repeat({ until: seq => seq >= top, schedule: Schedule.spaced('100 millis') }), Effect.timeout('15 seconds'))

          // The reader leaves the tab for long enough that what lands meanwhile is missed.
          yield* setVisibility(page, 'hidden')
          // Five minutes pass for the page's clock only: its timers (the socket's heartbeat) run as they would.
          yield* Effect.promise(() =>
            page.evaluate(() => {
              // oxlint-disable-next-line no-restricted-properties -- runs inside the page: moves the browser clock the away time is measured with
              const now = Date.now.bind(Date)
              // oxlint-disable-next-line no-restricted-properties -- runs inside the page: moves the browser clock the away time is measured with
              Date.now = () => now() + 5 * 60_000
            }),
          )
          // A background tab loses its socket: the page redials and resumes its watches from their cursors.
          yield* Effect.promise(() => Promise.all(sockets.splice(0).map(ws => ws.close({ code: 1006, reason: 'the tab slept' }))))
          yield* seeAttached(page, '#connection[data-status="connected"]')
          yield* invoke('messages.send', { thread, parts: [{ _tag: 'Text', text: 'Keep going' }] })
          yield* invoke('agent.run', { threadId: thread, wait: true })
          yield* seeText(page, '#messages', 'Answered while you were away.')
          yield* setVisibility(page, 'visible')
          yield* seeText(page, '[data-part="since"]', 'Since you left')

          // The reader wheels up: every notch moves the timeline, and the line goes down out of view.
          const scroller = page.locator('[id^="thread-scroll"]')
          const box = yield* Effect.promise(() => scroller.boundingBox())
          if (box === null) return assert.fail('the scroll box is drawn')
          yield* Effect.promise(() => page.mouse.move(box.x + box.width / 2, box.y + box.height / 2))
          for (let notch = 0; notch < 12; notch += 1) {
            yield* Effect.promise(() => page.mouse.wheel(0, -400))
            yield* Effect.promise(() => page.waitForTimeout(80))
          }
          const offset = yield* lineOffset(page)
          assert.isAbove(offset ?? -1, box.height, `the line left the view below as the reader scrolled up (offset ${String(offset)})`)
          // On to the thread's first message: the pages before the open's own land as the reader nears them.
          const first = page.locator('#messages [data-turn="user"]:has-text("Question 1:")')
          for (let notch = 0; notch < 200 && (yield* Effect.promise(() => first.count())) === 0; notch += 1) {
            yield* Effect.promise(() => page.mouse.wheel(0, -1200))
            yield* Effect.promise(() => page.waitForTimeout(60))
          }
          yield* seeVisible(page, '#messages [data-turn="user"]:has-text("Question 1:")')
          assert.deepStrictEqual(pageErrors, [])
        }).pipe(Effect.scoped),
      // Justified: one dev process and Chromium, a 240-message import and one scripted turn.
      180_000,
    )
  })
})
