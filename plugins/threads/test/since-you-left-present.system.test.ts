import { assert, describe, it } from '@effect/vitest'
import { invokeOperation } from '@notrecode/kernel-test/child'
import type { Page, WebSocketRoute } from '@playwright/test'
import { Deferred, Effect, Schedule, Schema } from 'effect'
import {
  fill,
  liveTimeout,
  openLiveSession,
  openSession,
  phone,
  platform,
  press,
  seeAttached,
  seeText,
  seeVisible,
  type Viewport,
} from '@notrecode/web-plugin/testing'

const artifacts = `${import.meta.dirname}/../artifacts`

/**
 * "Since you left" only for a reader who left (owner 2026-12-14: the line and the recap row showed up between two live
 * tool rows while the thread was in front of them, after the server was handed over). A reader who keeps the thread in
 * view gets no line and no recap row through a dropped `threads.see` (a restart or a handoff cuts it), a glance at
 * another tab, a second tab or a phone on the same thread, or another panel holding the focus; the server's place
 * follows what the page shows all along.
 */

const desktop: Viewport = { name: 'desktop', width: 1280, height: 800 }

const Seen = Schema.Struct({ seq: Schema.Number })
const Newest = Schema.Struct({ messages: Schema.Array(Schema.Struct({ seq: Schema.Number })) })

const script = JSON.stringify([{ text: ['First answer.'] }, { text: ['Second answer.'] }])

/** A second answer several screens long, so its end is out of sight until somebody scrolls. */
const longScript = JSON.stringify([
  { text: ['First answer.'] },
  { text: [`${Array.from({ length: 120 }, (_, line) => `Line ${line + 1} of the report.`).join('\n\n')}\n\nThe report ends here.`] },
])

/** The page's socket, proxied so a test can cut it the moment the page reports a place at or past the seq `cutFrom`. */
interface Link {
  cutFrom: number
  cut: number
}

/** The seq a `threads.see` call reports, or 0 for any other message. */
const reportedSeq = (message: string | Buffer) =>
  typeof message === 'string' && message.includes('"operation":"threads.see",') ? Number(/"seq":(\d+)/.exec(message)?.[1] ?? 0) : 0

const proxied = (page: Page, link: Link) =>
  Effect.promise(() =>
    page.routeWebSocket(
      () => true,
      (ws: WebSocketRoute) => {
        if (ws.protocols().includes('vite-hmr')) {
          ws.connectToServer()
          return
        }
        const server = ws.connectToServer()
        ws.onMessage(message => {
          // What a restart or a handoff does to a call in flight: the socket goes, the answer never comes.
          if (reportedSeq(message) >= link.cutFrom) {
            link.cutFrom = Infinity
            link.cut += 1
            void ws.close({ code: 1011, reason: 'the server was handed over' })
            return
          }
          server.send(message)
        })
        server.onMessage(message => ws.send(message))
      },
    ),
  )

/** Done once the server answered a `threads.see` this page sent for a seq past `place`. */
const answeredReport = (page: Page, place: number) =>
  Effect.gen(function* () {
    const answered = yield* Deferred.make<void>()
    const asked = new Set<string>()
    page.on('websocket', socket => {
      socket.on('framesent', ({ payload }) => {
        const id = reportedSeq(payload) > place ? /"id":"([^"]+)"/u.exec(String(payload))?.[1] : undefined
        if (id !== undefined) asked.add(id)
      })
      socket.on('framereceived', ({ payload }) => {
        if ([...asked].some(id => String(payload).includes(`"${id}"`))) Deferred.doneUnsafe(answered, Effect.void)
      })
    })

    return answered
  })

/** The page's transport, token and thread, and two reads of the thread: its newest seq and the reader's place. */
const threadOf = (page: Page) =>
  Effect.gen(function* () {
    const server = yield* Effect.promise(() => page.locator('meta[name="notrecode-server"]').getAttribute('content'))
    const token = yield* Effect.promise(() => page.locator('meta[name="notrecode-token"]').getAttribute('content'))
    const thread = new URL(page.url()).searchParams.get('thread') ?? ''
    if (server === null || token === null || thread === '') return yield* Effect.die(new Error('the page carries its transport URL, token and thread'))
    const invoke = (operation: string, input: Schema.Json) => invokeOperation({ server, token, operation, input })
    const newest = invoke('messages.list', { thread, order: 'desc', limit: 1 }).pipe(
      Effect.flatMap(body => Schema.decodeUnknownEffect(Schema.fromJsonString(Newest))(body)),
      Effect.map(page => page.messages[0]?.seq ?? 0),
    )
    const seen = invoke('threads.seen', { thread }).pipe(
      Effect.flatMap(body => Schema.decodeUnknownEffect(Schema.fromJsonString(Seen))(body)),
      Effect.map(place => place.seq),
    )
    // The page reported the newest message it shows: wait for its report, not for a time.
    const caughtUp = newest.pipe(
      Effect.flatMap(top => seen.pipe(Effect.repeat({ until: seq => seq >= top, schedule: Schedule.spaced('100 millis') }))),
      Effect.timeout('15 seconds'),
    )
    const turn = (text: string) =>
      invoke('messages.send', { thread, parts: [{ _tag: 'Text', text }] }).pipe(Effect.andThen(invoke('agent.run', { threadId: thread, wait: true })))

    return { thread, turn, newest, seen, caughtUp }
  })

const firstTurn = (page: Page) =>
  Effect.gen(function* () {
    yield* fill(page, '#message-draft', 'First question')
    yield* press(page, '#message-draft', 'Enter')
    yield* seeText(page, '#messages', 'First answer.')
    const thread = yield* threadOf(page)
    yield* thread.caughtUp
    // The reader opens the thread they read to its end, as after a reload or from the list.
    yield* Effect.promise(() => page.reload())
    yield* seeText(page, '#messages', 'First answer.')
    yield* seeAttached(page, '[id^="thread-scroll"][data-seen="read"]')

    return thread
  })

/** Neither the line nor the recap row is drawn. */
const noSinceYouLeft = (page: Page, where: string) =>
  Effect.gen(function* () {
    assert.strictEqual(yield* Effect.promise(() => page.locator('[data-part="since"]').count()), 0, `${where}: no "Since you left" line`)
    assert.strictEqual(yield* Effect.promise(() => page.locator('[data-catch-up="bar"]').count()), 0, `${where}: no recap row`)
  })

/**
 * Turns the mouse wheel over the thread, up until its end is out of sight and then down until nothing is left below. The
 * list counts from its end: `scrollTop` is 0 there and negative above it.
 */
const scrollToEnd = (page: Page, whose: string) =>
  Effect.gen(function* () {
    yield* seeText(page, '#messages', 'The report ends here.')
    const scroller = page.locator('[id^="thread-scroll"]')
    const wheelUntil = (by: number, reached: (below: number) => boolean, step: string) => {
      let below = Number.NaN
      return Effect.promise(async () => {
        await page.mouse.wheel(0, by)
        below = await scroller.evaluate(node => Math.abs(node.scrollTop))
        return below
      }).pipe(
        Effect.repeat({ until: reached, schedule: Schedule.spaced('50 millis') }),
        Effect.timeoutOrElse({ duration: '15 seconds', orElse: () => Effect.die(new Error(`${whose}: ${step}; ${below} px are below what it shows`)) }),
      )
    }
    yield* Effect.promise(() => scroller.hover())
    yield* wheelUntil(-600, below => below > 1000, 'the wheel did not take the page away from the end')
    yield* wheelUntil(600, below => below <= 1, 'the wheel did not take the page to the end')
  })

/** A tab the person switched away from: the page reads hidden and is told so, as Chromium does for a background tab. */
const setVisibility = (page: Page, state: 'hidden' | 'visible') =>
  Effect.promise(() =>
    page.evaluate(next => {
      Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => next })
      Object.defineProperty(document, 'hidden', { configurable: true, get: () => next === 'hidden' })
      document.dispatchEvent(new Event('visibilitychange'))
    }, state),
  )

describe('web: no "Since you left" while the reader stays', () => {
  it.layer(platform, { excludeTestServices: true })(it => {
    it.effect(
      'a report a server handoff cut is sent again, and the next reply draws no line',
      () =>
        Effect.gen(function* () {
          const { open, pageErrors, paths } = yield* openSession(script, { artifacts })
          const page = yield* open(desktop)
          const link: Link = { cutFrom: Infinity, cut: 0 }
          yield* proxied(page, link)
          yield* Effect.promise(() => page.reload())
          yield* seeVisible(page, '#message-draft')
          const thread = yield* firstTurn(page)

          // The report of the answer, not the one of the person's own message just before it: nothing later reports for it.
          link.cutFrom = (yield* thread.newest) + 2
          yield* thread.turn('Keep going')
          yield* seeText(page, '#messages', 'Second answer.')
          // The report follows the drawn answer, and the first one is always cut: the place catches up only by a second.
          yield* thread.caughtUp
          assert.strictEqual(link.cut, 1, 'the page reported its place while the socket went')
          yield* seeAttached(page, '#connection[data-status="connected"]')
          yield* noSinceYouLeft(page, 'after the handoff')
          yield* paths.shoot(page, 'web-thread-ux/since-you-left-present-handoff-desktop.png')
          assert.deepStrictEqual(pageErrors, [])
        }).pipe(Effect.scoped),
      // Justified: one dev process and Chromium, two reloads and two scripted turns.
      180_000,
    )

    it.effect(
      'a reply that lands during a glance at another tab draws no line when the tab comes back',
      () =>
        Effect.gen(function* () {
          const { open, pageErrors } = yield* openLiveSession(script, { artifacts })
          const page = yield* open(desktop)
          const thread = yield* firstTurn(page)

          yield* setVisibility(page, 'hidden')
          yield* thread.turn('Keep going')
          yield* seeText(page, '#messages', 'Second answer.')
          yield* setVisibility(page, 'visible')
          yield* thread.caughtUp
          yield* noSinceYouLeft(page, 'back from a glance')
          assert.deepStrictEqual(pageErrors, [])
        }).pipe(Effect.scoped),
      liveTimeout,
    )

    it.effect(
      'a second tab and a phone on the same thread, with another panel focused, draw no line',
      () =>
        Effect.gen(function* () {
          const { open, openAt, pageErrors, paths } = yield* openSession(script, { artifacts })
          const page = yield* open(desktop)
          const thread = yield* firstTurn(page)
          const path = `/?panel=p1&view=thread&thread=${thread.thread}`
          const second = yield* openAt(desktop, path)
          const small = yield* openAt(phone, path)
          yield* seeText(second, '#messages', 'First answer.')
          yield* seeText(small, '#messages', 'First answer.')
          // Both have read the reader's place: a reply that comes before that is one they missed, and draws the line.
          yield* Effect.forEach([second, small], each => seeAttached(each, '[id^="thread-scroll"][data-seen="read"]'))
          // The sidebar's thread list holds the focus while the thread stays open beside it.
          yield* Effect.promise(() => page.locator('#thread-search').focus())

          yield* thread.turn('Keep going')
          yield* Effect.forEach([page, second, small], each => seeText(each, '#messages', 'Second answer.'))
          yield* thread.caughtUp
          yield* noSinceYouLeft(page, 'the tab whose sidebar has the focus')
          yield* noSinceYouLeft(second, 'the second tab')
          yield* noSinceYouLeft(small, 'the phone')
          yield* paths.shoot(page, 'web-thread-ux/since-you-left-present-split-desktop.png')
          yield* paths.shoot(small, 'web-thread-ux/since-you-left-present-phone.png')
          assert.deepStrictEqual(pageErrors, [])
        }).pipe(Effect.scoped),
      // Justified: one dev process and Chromium, a reload, three pages and two scripted turns.
      180_000,
    )

    it.effect(
      "an agent's page scrolls the thread to its end and the reader's place stays; the reader's own page moves it",
      () =>
        Effect.gen(function* () {
          const { open, openAt, pageErrors } = yield* openSession(longScript, { artifacts })
          const page = yield* open(desktop)
          const thread = yield* firstTurn(page)
          const place = yield* thread.newest
          yield* Effect.promise(() => page.close())

          const path = `/?panel=p1&view=thread&thread=${thread.thread}`
          const driven = yield* openAt(desktop, path)
          const address = driven.url()
          // What a browser a program drives says of itself, which the harness hides from every other page.
          yield* Effect.promise(() =>
            driven.addInitScript(() => {
              Object.defineProperty(Object.getPrototypeOf(globalThis.navigator), 'webdriver', { configurable: true, get: () => true })
            }),
          )
          yield* Effect.promise(() => driven.goto('about:blank'))
          yield* thread.turn('Keep going')
          assert.strictEqual(yield* thread.seen, place, 'nobody has the thread open while the long answer comes')

          const answered = yield* answeredReport(driven, place)
          yield* Effect.promise(() => driven.goto(address))
          assert.isTrue(yield* Effect.promise(() => driven.evaluate(() => navigator.webdriver)), 'the page says a program drives it')
          yield* scrollToEnd(driven, "the agent's page")
          yield* Deferred.await(answered).pipe(
            Effect.timeoutOrElse({ duration: '15 seconds', orElse: () => Effect.die(new Error("the server answered no report of the agent's page")) }),
          )
          assert.strictEqual(yield* thread.seen, place, "the agent's page moved nothing")
          yield* Effect.promise(() => driven.close())

          const back = yield* openAt(desktop, path)
          yield* seeAttached(back, '[data-part="since"]')
          yield* scrollToEnd(back, "the reader's page")
          yield* thread.caughtUp
          assert.deepStrictEqual(pageErrors, [])
        }).pipe(Effect.scoped),
      // Justified: one dev process and Chromium, four page loads and two scripted turns; only a browser scrolls.
      180_000,
    )
  })
})
