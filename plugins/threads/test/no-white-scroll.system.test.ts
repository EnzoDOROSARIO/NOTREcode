import { assert, describe, it } from '@effect/vitest'
import { Console, Effect, Schema } from 'effect'
import { notreCli, openSession, platform, seeVisible, type Viewport } from '@notrecode/web-plugin/testing'

/**
 * A fast scroll never leaves the visible area empty (owner, 2026-12-22: "on somewhat busy machines (like now) scrolling
 * too fast still gives me a white screen"). The timeline draws the newest page of messages and, above it, half a screen of
 * grey rows at most for the pages not read yet; a reader who outruns the read-ahead meets those.
 *
 * The test flings the scroll both ways with the CPU slowed six times, as a busy machine's frames are, and counts the
 * frames where the visible area holds no row and no placeholder, and those where it holds no row: the reader must never see
 * either.
 */

const viewport: Viewport = { name: 'desktop', width: 1280, height: 800 }

/**
 * The turns the thread holds: two messages each. The whole export travels as one CLI argument, and a process argument stops
 * at 128 kB, so the thread is as tall as it needs to be without being wider than that.
 */
const turns = 60
/** How far one frame of the fling may step at most, in px: a wheel's flick is smaller, a thumb's throw is not. */
const step = 40
/** How many frames the throw lasts (a slow machine's fling, which is the one that shows a white screen). */
const frames = 60

const human = { id: 'local', kind: 'human', installation: null } as const
const agent = { id: 'agent', kind: 'agent', installation: null } as const

/** A `threads.export` document of tall turns: a paragraph of thirty sentences each, so a page is thousands of px tall. */
const exported = (now: number) => {
  const message = (turn: number, author: typeof human | typeof agent, text: string) => ({
    id: `${author.id}${turn}`,
    thread: 'fling',
    seq: turn * 2 + (author === human ? 1 : 2),
    parts: [{ _tag: 'Text', text }],
    author,
    onBehalfOf: null,
    correlationId: `${author.id}${turn}`,
    at: now - (turns - turn) * 60_000 + (author === human ? 0 : 30_000),
  })
  return {
    format: 'notrecode.threads.export',
    version: 1,
    exportedAt: now,
    thread: {
      id: 'fling',
      title: 'A thread to fling',
      project: null,
      createdBy: human,
      createdAt: now - turns * 60_000,
      updatedAt: now,
      archivedAt: null,
      forkedFrom: null,
      importedFrom: null,
    },
    messages: Array.from({ length: turns }, (_, turn) => [
      message(turn, human, `Question ${turn + 1}: ${'A paragraph that makes the transcript scroll. '.repeat(6)}`),
      message(turn, agent, `Answer ${turn + 1}: ${'A paragraph that makes the transcript scroll. '.repeat(14)}`),
    ]).flat(),
  }
}

const Imported = Schema.fromJsonString(Schema.Struct({ id: Schema.String }))

/** What the fling saw: how many frames held no row, and what the pane's middle hit on them. */
interface FlingReport {
  readonly frames: number
  readonly holes: number
  /** The frames that held nothing, with the boxes around them: what to read the cause from. */
  readonly hits: ReadonlyArray<string>
  /** The frames that showed the placeholder, the rows above the loaded page not read yet. */
  readonly reserved: number
  /** The frames that showed no row. */
  readonly bare: number
}

const fling = (page: import('@playwright/test').Page) =>
  Effect.promise(() =>
    page.evaluate(
      async ({ step, frames }): Promise<FlingReport> => {
        const scroller = document.querySelector<HTMLElement>('[id^="thread-scroll"]')
        const messages = document.getElementById('messages')
        if (scroller === null || messages === null) throw new Error('the timeline drew no scroll box')
        const frame = () => new Promise<void>(resolve => requestAnimationFrame(() => resolve()))
        const drawnRows = () => messages.querySelectorAll('[data-turn]').length
        for (let settle = 0; settle < 5; settle += 1) await frame()

        const hits: Array<string> = []
        let counted = 0
        let holes = 0
        let reserved = 0
        let bare = 0
        /**
         * How much of the pane holds something: nine points down its centre line, each inside a row or inside the
         * placeholder that stands for the rows not read yet. Counted over boxes, not one hit-tested pixel (the
         * placeholder takes no pointer events on purpose), and as a share, so a 24 px seam between two messages is not
         * a hole while a pane of reserved, undrawn height is.
         */
        const probe = () => {
          const pane = scroller.getBoundingClientRect()
          const rows = [...messages.querySelectorAll('[data-turn]')].map(row => row.getBoundingClientRect())
          // From its first bar to its last, not its box: the box once spanned the whole reserved height, bars off screen.
          const space = document.querySelector('[data-part="timeline-history-reserve"]')?.getBoundingClientRect()
          const bars = [...document.querySelectorAll('[data-part="timeline-earlier-placeholder"] > div')].map(group => group.getBoundingClientRect())
          const [firstBar, lastBar] = [bars[0], bars.at(-1)]
          const placeholder =
            space === undefined || firstBar === undefined || lastBar === undefined
              ? undefined
              : new DOMRect(firstBar.x, firstBar.y, firstBar.width, Math.min(lastBar.bottom, space.bottom) - firstBar.top)
          const covers = (at: number) => (rect: DOMRect) => rect.height > 0 && rect.top <= at && rect.bottom >= at
          const within = (rect: DOMRect) => rect.height > 0 && rect.bottom > pane.top + 1 && rect.top < pane.bottom - 1
          const unread = placeholder !== undefined && within(placeholder)
          const drawn = [...rows, ...(placeholder === undefined ? [] : [placeholder])].filter(rect => rect.height > 0)
          const lines = Array.from({ length: 9 }, (_, index) => pane.top + ((index + 0.5) / 9) * pane.height)
          const cover = lines.filter(at => drawn.some(covers(at))).length / lines.length
          return { cover, unread, bare: !rows.some(within), drawn: drawnRows() }
        }

        // A throw towards the thread's first message: each frame steps further than the last, as momentum does, until the
        // top or the frame budget. Then the same throw back to the newest message.
        for (const direction of [-1, 1]) {
          for (let index = 1; index <= frames; index += 1) {
            scroller.scrollTop += direction * index * step
            await frame()
            const seen = probe()
            counted += 1
            if (seen.unread) reserved += 1
            if (seen.bare) bare += 1
            if (seen.cover < 0.5) {
              holes += 1
              hits.push(`${String(direction)} ${String(index)} drawn=${String(seen.drawn)} cover=${seen.cover.toFixed(2)}`)
            }
            if (direction === -1 && Math.abs(scroller.scrollTop) >= scroller.scrollHeight - scroller.clientHeight) break
            if (direction === 1 && scroller.scrollTop >= 0) break
          }
        }
        return { frames: counted, holes, hits, reserved, bare }
      },
      { step, frames },
    ),
  )

describe('web: a fast scroll never leaves the visible area empty', () => {
  it.layer(platform, { excludeTestServices: true })(it => {
    it.effect(
      'a fling with the CPU slowed six times keeps a row or a placeholder in the pane on every frame',
      () =>
        Effect.gen(function* () {
          const { openAt, pageErrors, home } = yield* openSession('[]')
          const imported = yield* Schema.decodeEffect(Imported)(
            yield* notreCli(home, ['ops', 'run', 'threads.import', JSON.stringify({ document: exported(Date.UTC(2026, 11, 22, 9)), asNew: true }), '--json']),
          )
          // The link the thread's Copy link writes: a first load carrying the thread, so no reload can drop it.
          const page = yield* openAt(viewport, `/?panel=p1&view=thread&thread=${encodeURIComponent(imported.id)}`)
          yield* seeVisible(page, `#messages [data-turn="agent"]:has-text("Answer ${turns}:")`, 20_000)
          // A busy machine's frames: a scroll lands while the pane still shows the one before it.
          const cdp = yield* Effect.promise(() => page.context().newCDPSession(page))
          yield* Effect.promise(() => cdp.send('Emulation.setCPUThrottlingRate', { rate: 6 }))

          const report = yield* fling(page)
          // The numbers, for the change's description: what the throw saw on this host and browser.
          yield* Console.log(`fling: ${JSON.stringify(report)}`)
          // The reasoning the number supports: how much of the throw met the pages not read yet at all.
          assert.isAbove(report.reserved, 0, 'the throw reached the pages that have not landed, where the white screen is')
          assert.strictEqual(report.bare, 0, 'words stay in view on every frame')
          assert.strictEqual(
            report.holes,
            0,
            `${String(report.holes)} of ${String(report.frames)} frames held no row (pane hit: ${report.hits.slice(0, 5).join(', ')})`,
          )
          assert.deepStrictEqual(pageErrors, [], 'no page errors')
          yield* Effect.promise(() => page.close())
        }).pipe(Effect.scoped),
      // Boots the dev server and Chromium, imports a 400-message thread, then throws its scroll both ways on a 6x slower CPU.
      240_000,
    )
  })
})
