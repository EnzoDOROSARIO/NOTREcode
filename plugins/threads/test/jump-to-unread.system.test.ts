import { assert, describe, it } from '@effect/vitest'
import { Effect, Schedule, Schema } from 'effect'
import { openSession, openStatus, platform, runPageCommand, seeVisible, type Viewport } from '@notrecode/web-plugin/testing'
import { windowLimit } from '../src/ui/message-window.ts'

/**
 * A thread opened after a long absence goes straight to its "Since you left" line, and back to it from the newest message
 * (owner 2026-12-24: scrolling all the way up to the message from before the night took about a minute). Only the pages
 * around the line are drawn, the one read ahead of the reader included, never all the messages between it and the newest
 * one, and scrolling down from it reads on to the thread's end.
 */

const viewports: ReadonlyArray<Viewport> = [
  { name: 'desktop', width: 1280, height: 800 },
  { name: 'phone', width: 390, height: 844 },
]

/** The last message read before the night: more than three pages above the newest one. */
const readTo = 60
/** The messages of the thread: five pages. The export travels as one process argument, which stops at 128 kB. */
const messages = 400
/** Between two messages: the thread spans five days, so a day's divider moves up with each older page of its day. */
const apart = 17 * 60_000

const human = { id: 'local', kind: 'human', installation: null } as const
const agent = { id: 'agent', kind: 'agent', installation: null } as const

/** A tool call and its result: their rows measure themselves as they are drawn, in the middle of a page's draw. */
const called = (index: number) => [
  { _tag: 'ToolCall', callId: `call-${index}`, tool: 'fs.read', input: { path: `/src/module-${index}.ts` } },
  { _tag: 'ToolResult', callId: `call-${index}`, output: 'export const value = 1', isError: false },
]

/** A `threads.export` document whose rows have many different heights, so an estimated height would show as a jump. */
const exported = (now: number) => ({
  format: 'notrecode.threads.export',
  version: 1,
  exportedAt: now,
  thread: {
    id: 'window',
    title: 'A long week',
    project: null,
    createdBy: human,
    createdAt: now - messages * apart,
    updatedAt: now,
    archivedAt: null,
    forkedFrom: null,
    importedFrom: null,
  },
  messages: Array.from({ length: messages }, (_, index) => ({
    id: `w${index + 1}`,
    thread: 'window',
    seq: index + 1,
    parts: [{ _tag: 'Text', text: `Row ${index + 1}.${'\n\nmore'.repeat((index * 7) % 11)}` }, ...(index % 6 === 1 ? called(index) : [])],
    author: index % 2 === 0 ? human : agent,
    onBehalfOf: null,
    correlationId: `w${index + 1}`,
    at: now - (messages - index) * apart,
  })),
})

const Imported = Schema.Struct({ id: Schema.String })

/** Where the line sits in the pane, and how many messages are drawn; null while the line is not drawn. */
const lineAt = (page: import('@playwright/test').Page) =>
  Effect.promise(() =>
    page.evaluate(() => {
      const pane = document.querySelector('[id^="thread-scroll"]')?.getBoundingClientRect()
      const line = document.querySelector('[data-part="since"]')?.getBoundingClientRect()
      const drawn = new Set([...document.querySelectorAll<HTMLElement>('#messages [data-message-id]')].map(row => row.dataset.messageId)).size
      return pane === undefined || line === undefined ? null : { inPane: line.top >= pane.top && line.bottom <= pane.bottom, drawn }
    }),
  )

const seeLine = (page: import('@playwright/test').Page) =>
  lineAt(page).pipe(Effect.repeat({ until: line => line?.inPane === true, schedule: Schedule.spaced('50 millis') }), Effect.timeout('15 seconds'))

/** Whether the message `id` is on screen in the pane, in any part. */
const inPane = (page: import('@playwright/test').Page, id: string) =>
  Effect.promise(() =>
    page.evaluate(id => {
      const pane = document.querySelector('[id^="thread-scroll"]')?.getBoundingClientRect()
      const row = document.querySelector(`#messages [data-message-id="${CSS.escape(id)}"]`)?.getBoundingClientRect()
      return pane !== undefined && row !== undefined && row.bottom > pane.top && row.top < pane.bottom
    }, id),
  )

/** Where the message and the line stand, for the report of a jump that did not arrive. */
const placeOf = (page: import('@playwright/test').Page, id: string) =>
  Effect.promise(() =>
    page.evaluate(id => {
      const pane = document.querySelector('[id^="thread-scroll"]')
      const top = (selector: string) => Math.round(document.querySelector(selector)?.getBoundingClientRect().top ?? Number.NaN)
      return `message ${top(`#messages [data-message-id="${CSS.escape(id)}"]`)}, line ${top('[data-part="since"]')}, offset ${pane?.scrollTop ?? 'none'}, pane ${pane?.clientHeight ?? 'none'}`
    }, id),
  )

const seeInPane = (page: import('@playwright/test').Page, id: string) =>
  inPane(page, id).pipe(Effect.repeat({ until: seen => seen, schedule: Schedule.spaced('50 millis') }), Effect.timeout('15 seconds'))

/** A row draws at the thread's foot, as a plugin's does, and the page has the frames to answer it. */
const drawMore = (page: import('@playwright/test').Page) =>
  Effect.promise(() =>
    page.evaluate(async () => {
      const row = document.createElement('div')
      row.style.height = '20px'
      document.querySelector('#messages')?.append(row)
      for (let frame = 0; frame < 5; frame += 1) await new Promise<void>(resolve => requestAnimationFrame(() => resolve()))
      row.remove()
    }),
  )

describe('web: the way back to the last message read before a long absence', () => {
  it.layer(platform, { excludeTestServices: true })(it => {
    it.effect(
      'opens on the line, returns to it from the newest message, and scrolls down from it to the end',
      () =>
        Effect.gen(function* () {
          const { open, pageErrors, invoke } = yield* openSession('[]')
          for (const viewport of viewports) {
            const page = yield* open(viewport)
            // oxlint-disable-next-line notrecode/no-wall-clock-in-tests, no-restricted-properties -- runs inside the page, where WallClock is not loaded; the clock the server dates the thread's idleness by
            const now = yield* Effect.promise(() => page.evaluate(() => Date.now()))
            const { id } = Schema.decodeUnknownSync(Imported)(yield* invoke('threads.import', { document: exported(now), asNew: true }))
            yield* invoke('threads.see', { thread: id, seq: readTo })
            yield* Effect.promise(() => page.goto(`${page.url().split('?')[0] ?? ''}?thread=${encodeURIComponent(id)}`))

            const opened = yield* seeLine(page)
            const newest = page.locator(`#messages [data-message-id]:has-text("Row ${messages}.")`)
            assert.isAtMost(opened?.drawn ?? Infinity, windowLimit, `${viewport.name}: only the pages around the line are drawn`)
            assert.strictEqual(yield* Effect.promise(() => newest.count()), 0, `${viewport.name}: the messages up to the newest one are not read`)

            yield* Effect.promise(() => page.locator('[id^="to-bottom"]').click())
            yield* seeVisible(page, `#messages [data-message-id]:has-text("Row ${messages}.")`, 15_000)
            assert.isNull(yield* lineAt(page), `${viewport.name}: the newest page does not hold the line`)

            yield* openStatus(page)
            yield* Effect.promise(() => page.locator('[data-catch-up="show"]').click())
            const returned = yield* seeLine(page)
            assert.isAtMost(returned?.drawn ?? Infinity, windowLimit, `${viewport.name}: only the pages around the line again`)
            assert.strictEqual(yield* Effect.promise(() => newest.count()), 0, `${viewport.name}: the newest message is let go again`)

            // Down again, as a reader does: each page after the line is read as they near it.
            yield* Effect.promise(() => page.locator('[id^="thread-scroll"]').hover())
            for (let notch = 0; notch < 400 && (yield* Effect.promise(() => newest.count())) === 0; notch += 1) {
              yield* Effect.promise(() => page.mouse.wheel(0, 500))
              yield* Effect.promise(() => page.evaluate(() => new Promise<void>(resolve => requestAnimationFrame(() => resolve()))))
            }
            assert.isAbove(yield* Effect.promise(() => newest.count()), 0, `${viewport.name}: scrolling down reaches the newest message`)
            assert.deepStrictEqual(pageErrors, [])
          }
        }).pipe(Effect.scoped),
      // Justified: one dev process and Chromium, and a 400-message import for each of two screens.
      180_000,
    )

    /** The thread opened on its line, once per screen, and what each case does there. */
    const fromTheLine = <R>(act: (page: import('@playwright/test').Page, viewport: Viewport) => Effect.Effect<void, unknown, R>) =>
      Effect.gen(function* () {
        const { open, pageErrors, invoke } = yield* openSession('[]')
        for (const viewport of viewports) {
          const page = yield* open(viewport)
          // oxlint-disable-next-line notrecode/no-wall-clock-in-tests, no-restricted-properties -- runs inside the page, where WallClock is not loaded; the clock the server dates the thread's idleness by
          const now = yield* Effect.promise(() => page.evaluate(() => Date.now()))
          const { id } = Schema.decodeUnknownSync(Imported)(yield* invoke('threads.import', { document: exported(now), asNew: true }))
          yield* invoke('threads.see', { thread: id, seq: readTo })
          // By command: the test's pairing presses a menu, which must be over before the thread is there to see it.
          yield* runPageCommand({ page, command: 'page.thread.open', input: { threadId: id } })
          yield* seeLine(page).pipe(Effect.mapError(() => new Error(`${viewport.name}: the thread did not open on its line`)))
          yield* act(page, viewport)
          assert.deepStrictEqual(pageErrors, [])
          yield* Effect.promise(() => page.close())
        }
      }).pipe(Effect.scoped)

    it.effect(
      "leaves the line for an agent's jump, which comes with no pointer and no key",
      () =>
        fromTheLine((page, viewport) =>
          Effect.gen(function* () {
            // A message the page already drew, further down than the line: the line stays drawn, so it could pull the pane back.
            const target = yield* Effect.promise(() =>
              page.evaluate(() => {
                const line = document.querySelector('[data-part="since"]')?.getBoundingClientRect().bottom ?? 0
                const pane = document.querySelector('[id^="thread-scroll"]')?.clientHeight ?? 0
                const rows = [...document.querySelectorAll<HTMLElement>('#messages [data-message-id]')]
                return rows.find(row => row.getBoundingClientRect().top > line + 1.5 * pane)?.dataset.messageId ?? ''
              }),
            )
            assert.notStrictEqual(target, '', `${viewport.name}: a message further down is drawn`)
            yield* runPageCommand({ page, command: 'page.timeline.message.reveal', input: { messageId: target } })
            yield* seeInPane(page, target).pipe(
              Effect.catch(() => placeOf(page, target)),
              Effect.map(place => assert.strictEqual(place, true, `${viewport.name}: the message jumped to never came into view`)),
            )
            yield* drawMore(page)
            assert.isTrue(yield* inPane(page, target), `${viewport.name}: the message jumped to stays in view as a row draws`)
          }),
        ),
      // Justified: one dev process and Chromium, and a 400-message import for each of two screens.
      180_000,
    )

    it.effect(
      'leaves the line for Newest pressed as assistive technology or a script does, with no pointer and no key',
      () =>
        fromTheLine((page, viewport) =>
          Effect.gen(function* () {
            yield* Effect.promise(() => page.locator('[id^="to-bottom"]').evaluate((button: HTMLElement) => button.click()))
            yield* seeVisible(page, `#messages [data-message-id]:has-text("Row ${messages}.")`, 15_000).pipe(
              Effect.mapError(() => new Error(`${viewport.name}: the newest message never came`)),
            )
            yield* drawMore(page)
            assert.isNull(yield* lineAt(page), `${viewport.name}: the newest page does not hold the line`)
          }),
        ),
      // Justified: one dev process and Chromium, and a 400-message import for each of two screens.
      180_000,
    )
  })
})
