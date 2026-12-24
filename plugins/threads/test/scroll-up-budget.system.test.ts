import { assert, describe, it } from '@effect/vitest'
import { Console, Effect, Schedule, Schema } from 'effect'
import { openSession, platform, seeVisible, type Viewport } from '@notrecode/web-plugin/testing'

/**
 * Scrolling up a long thread at a reader's pace shows messages, not the grey rows that stand for messages not read yet,
 * also while twenty other threads are being written to: older pages are read ahead of the scroll (`reach-edge.ts`).
 * Counted in frames of a fixed step, never in milliseconds: a slow machine draws fewer frames and scrolls slower with them.
 */

const viewport: Viewport = { name: 'desktop', width: 1280, height: 800 }
/** Five pages of messages. */
const messages = 400
const writers = 20
/** What one frame scrolls, in px: 2,400 px a second at 60 frames, three screens. */
const step = 40
/** Forty-five screens: past the pages loaded when the thread opens, and still inside the thread at the end. */
const frames = 900
/** The budget: the frames that may show a grey row, one in fifty. */
const greyFrames = frames / 50

const human = { id: 'local', kind: 'human', installation: null } as const
const agent = { id: 'agent', kind: 'agent', installation: null } as const

const exported = (now: number) => ({
  format: 'notrecode.threads.export',
  version: 1,
  exportedAt: now,
  thread: {
    id: 'budget',
    title: 'A long night',
    project: null,
    createdBy: human,
    createdAt: now - messages * 60_000,
    updatedAt: now,
    archivedAt: null,
    forkedFrom: null,
    importedFrom: null,
  },
  messages: Array.from({ length: messages }, (_, index) => ({
    id: `b${index + 1}`,
    thread: 'budget',
    seq: index + 1,
    parts: [{ _tag: 'Text', text: `Row ${index + 1}.${'\n\nmore'.repeat(4 + (index % 5))}` }],
    author: index % 2 === 0 ? human : agent,
    onBehalfOf: null,
    correlationId: `b${index + 1}`,
    at: now - (messages - index) * 60_000,
  })),
})

const WithId = Schema.Struct({ id: Schema.String })

/** Scrolls up one step a frame and counts the frames where the space of messages not read yet reaches into the pane. */
const scrollUp = (page: import('@playwright/test').Page) =>
  Effect.promise(() =>
    page.evaluate(
      async ({ step, frames }) => {
        const scroller = document.querySelector<HTMLElement>('[id^="thread-scroll"]')
        if (scroller === null) throw new Error('the timeline drew no scroll box')
        const from = scroller.scrollTop
        let grey = 0
        for (let index = 0; index < frames; index += 1) {
          scroller.scrollTop -= step
          await new Promise<void>(resolve => requestAnimationFrame(() => resolve()))
          const space = document.querySelector('[data-part="timeline-history-reserve"]')?.getBoundingClientRect()
          const pane = scroller.getBoundingClientRect()
          if (space !== undefined && space.height > 0 && space.bottom > pane.top + 1 && space.top < pane.bottom) grey += 1
        }
        return { grey, scrolled: from - scroller.scrollTop }
      },
      { step, frames },
    ),
  )

describe('web: scrolling up a long thread', () => {
  it.layer(platform, { excludeTestServices: true })(it => {
    it.effect(
      'shows messages, not grey rows, at a reader’s pace while twenty threads are written to',
      () =>
        Effect.gen(function* () {
          const { openAt, pageErrors, invoke } = yield* openSession('[]')
          const { id } = Schema.decodeUnknownSync(WithId)(yield* invoke('threads.import', { document: exported(Date.UTC(2026, 11, 24, 6)), asNew: true }))
          const page = yield* openAt(viewport, `/?panel=p1&view=thread&thread=${encodeURIComponent(id)}`)
          yield* seeVisible(page, `#messages [data-message-id]:has-text("Row ${messages}.")`, 20_000)

          let written = 0
          for (let writer = 0; writer < writers; writer += 1) {
            const { id: thread } = Schema.decodeUnknownSync(WithId)(yield* invoke('threads.create', { title: `Writer ${writer}` }))
            // A message a second each, so twenty a second: a busy night writes four a second over all its threads.
            yield* invoke('messages.send', { thread, parts: [{ _tag: 'Text', text: 'Still at work.' }] }).pipe(
              Effect.tap(() => Effect.sync(() => (written += 1))),
              Effect.repeat(Schedule.spaced('1 second')),
              Effect.forkScoped,
            )
          }
          written = 0
          const report = yield* scrollUp(page)
          yield* Console.log(`scroll up: ${JSON.stringify({ ...report, frames, written })}`)

          assert.isAtLeast(written, writers, 'the other threads were written to meanwhile')
          assert.isAtLeast(report.scrolled, (frames * step) / 2, 'the scroll went past the pages the thread opened with')
          assert.isAtMost(report.grey, greyFrames, `${report.grey} of ${frames} frames showed grey rows`)
          assert.deepStrictEqual(pageErrors, [], 'no page errors')
        }).pipe(Effect.scoped),
      // Boots the dev server and Chromium, then draws 900 frames of a 400-message thread.
      120_000,
    )
  })
})
