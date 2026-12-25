import { assert, describe, it } from '@effect/vitest'
import type { Page } from '@playwright/test'
import { Console, Effect, Schema } from 'effect'
import { openSession, platform, seeVisible } from '@notrecode/web-plugin/testing'

/**
 * The wheel moves the reader no further than it turned, while the first pages of older messages answer late and the next
 * ones fast. On 24 December a live thread stood 1,670,000 px up after a wheel that had turned 246,500, over grey rows.
 */

const messages = 6000
const wheelStep = 500
/** Turns of the wheel one way: the pages asked for in the first `heldSteps` answer after them, the later ones at once. */
const wheelSteps = 240
const heldSteps = 75
/** The heights of drawn rows in that thread, in pixels; three messages in four are tool calls and fold into the next one. */
const heights = [
  356, 356, 468, 506, 149, 529, 767, 789, 627, 302, 373, 516, 156, 283, 356, 292, 318, 283, 273, 213, 178, 356, 659, 294, 227, 317, 182, 317, 426, 357, 1099,
  134, 400, 533, 356, 312, 721, 258, 1403, 190,
]
/** About what one more paragraph adds to a row, in pixels. */
const paragraph = 36
/** How far the count of messages passed may be off as a distance: it is read from the mean height of the loaded ones. */
const slack = 1.5
const human = { id: 'local', kind: 'human', installation: null } as const
const agent = { id: 'agent', kind: 'agent', installation: null } as const

interface Variant {
  readonly name: string
  /** Every fifth drawn row holds a diagram or a code block, which take their height after they are drawn. */
  readonly grows: boolean
  readonly back: boolean
}

const variants: ReadonlyArray<Variant> = [
  { name: 'up, rows that change height after they are drawn', grows: true, back: false },
  { name: 'up and down again, rows of unequal height', grows: false, back: true },
]

const late = (row: number) =>
  row % 2 === 0 ? '\n\n```mermaid\nflowchart TD\n  A[Ask] --> B[Read] --> C[Draw]\n```' : `\n\n\`\`\`ts\n${'const value = 1\n'.repeat(30)}\`\`\``

const parts = (seq: number, grows: boolean) => {
  if (seq % 4 !== 0)
    return [
      { _tag: 'ToolCall', callId: `call-${seq}`, tool: 'fs.read', input: { path: `/src/module-${seq}.ts` } },
      { _tag: 'ToolResult', callId: `call-${seq}`, output: 'export const value = 1', isError: false },
    ]
  const row = seq / 4
  const more = '\n\nmore'.repeat(Math.round((heights[row % heights.length] ?? 0) / paragraph))
  return [{ _tag: 'Text', text: `Row ${seq}.${more}${grows && row % 5 === 0 ? late(row) : ''}` }]
}

const exported = (now: number, grows: boolean) => ({
  format: 'notrecode.threads.export',
  version: 1,
  exportedAt: now,
  thread: {
    id: 'wheel',
    title: 'A long thread',
    project: null,
    createdBy: human,
    createdAt: now - messages * 60_000,
    updatedAt: now,
    archivedAt: null,
    forkedFrom: null,
    importedFrom: null,
  },
  messages: Array.from({ length: messages }, (_, index) => ({
    id: `w${index + 1}`,
    thread: 'wheel',
    seq: index + 1,
    parts: parts(index + 1, grows),
    author: agent,
    onBehalfOf: null,
    correlationId: `w${index + 1}`,
    at: now - (messages - index) * 60_000,
  })),
})

const WithId = Schema.Struct({ id: Schema.String })

/** Holds the pages of messages asked for while `held`; letting go sends them all on. */
const holdsPages = (page: Page) =>
  Effect.promise(async () => {
    const waiting: Array<() => void> = []
    const link = { held: false, asked: 0 }
    await page.routeWebSocket(
      () => true,
      ws => {
        const server = ws.connectToServer()
        if (ws.protocols().includes('vite-hmr')) return
        ws.onMessage(message => {
          const text = message.toString()
          const wanted = text.includes('"messages.list"') && text.includes('"cursor"')
          if (wanted) link.asked += 1
          if (wanted && link.held) waiting.push(() => server.send(message))
          else server.send(message)
        })
      },
    )
    return {
      hold: () => {
        link.held = true
      },
      letGo: () => {
        link.held = false
        for (const send of waiting.splice(0)) send()
      },
      asked: () => link.asked,
    }
  })

/** The scroll offset, the first message in view (none under grey rows alone) and the mean height of a loaded message. */
const place = (page: Page) =>
  Effect.promise(() =>
    page.evaluate(async () => {
      await new Promise<void>(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve())))
      const scroller = document.querySelector('[id^="thread-scroll"]')
      const pane = scroller?.getBoundingClientRect() ?? new DOMRect()
      const rows = [...document.querySelectorAll('#messages [data-message-id]')]
        .map(row => ({
          box: row.getBoundingClientRect(),
          number: Number(/Row (\d+)\./u.exec(row.textContent ?? '')?.[1] ?? Number.NaN),
        }))
        .filter(row => Number.isFinite(row.number))
      const first = rows.find(row => row.box.height > 0 && row.box.bottom > pane.top && row.box.top < pane.bottom)
      const [top, bottom] = [rows[0], rows.at(-1)]
      // Per message of the thread, the folded ones included.
      const height = top === undefined || bottom === undefined ? Number.NaN : (bottom.box.bottom - top.box.top) / (bottom.number - top.number + 4)
      return { offset: Math.abs(scroller?.scrollTop ?? Number.NaN), row: first?.number ?? null, height, pane: pane.height }
    }),
  )

/** Waits for a message in view, at most 20 s; a reader left in grey rows is told by the place read after it. */
const rowShown = (page: Page) =>
  Effect.promise(() =>
    page
      .waitForFunction(
        () => {
          const pane = document.querySelector('[id^="thread-scroll"]')?.getBoundingClientRect() ?? new DOMRect()
          return [...document.querySelectorAll('#messages [data-message-id]')].some(row => {
            const box = row.getBoundingClientRect()
            return /Row \d+\./u.test(row.textContent ?? '') && box.height > 0 && box.bottom > pane.top && box.top < pane.bottom
          })
        },
        undefined,
        { timeout: 20_000 },
      )
      .then(
        () => true,
        () => false,
      ),
  )

describe('web: how far the wheel carries the reader', () => {
  it.live.each(variants)(
    '$name: the wheel moves the reader no further than it turned while older messages answer late',
    ({ name, grows, back }) =>
      Effect.gen(function* () {
        const session = yield* openSession('[]', { artifacts: new URL('../artifacts', import.meta.url).pathname })
        const thread = exported(Date.UTC(2026, 11, 24, 6), grows)
        const { id } = Schema.decodeUnknownSync(WithId)(yield* session.invoke('threads.import', { document: thread, asNew: true }))
        const page = yield* session.openAt({ name: 'desktop', width: 1280, height: 800 }, `/?panel=p1&view=thread&thread=${encodeURIComponent(id)}`)
        const link = yield* holdsPages(page)
        yield* Effect.promise(() => page.reload())
        yield* seeVisible(page, `#messages [data-message-id]:has-text("Row ${messages}.")`, 60_000)
        const pane = yield* Effect.promise(() => page.locator('[id^="thread-scroll"]').first().boundingBox())
        yield* Effect.promise(() => page.mouse.move((pane?.x ?? 0) + (pane?.width ?? 0) / 2, (pane?.y ?? 0) + (pane?.height ?? 0) / 2))

        const wheel = wheelStep * wheelSteps
        for (const direction of back ? [-1, 1] : [-1]) {
          const start = yield* place(page)
          let [furthest, grey] = [0, 0]
          link.hold()
          for (let step = 1; step <= wheelSteps; step += 1) {
            if (step === heldSteps) link.letGo()
            yield* Effect.promise(() => page.mouse.wheel(0, direction * wheelStep))
            const now = yield* place(page)
            furthest = Math.max(furthest, Math.abs(now.offset - start.offset))
            if (now.row === null) grey += 1
          }
          yield* rowShown(page)
          const end = yield* place(page)
          const height = Math.max(start.height, end.height)
          const passed = end.row === null || start.row === null ? null : Math.round(Math.abs(start.row - end.row) * height)
          yield* Console.log(
            `WHEEL ${name} ${direction < 0 ? 'up' : 'down'} ${wheel} px: ${JSON.stringify({ furthest, passed, grey, asked: link.asked(), start, end })}`,
          )

          assert.isAbove(link.asked(), 1, 'pages were asked for and answered late on the way')
          assert.isAtMost(furthest, wheel + start.pane, 'the scroll offset moved no more than the wheel turned')
          assert.isNotNull(passed, 'the reader ends at a message, not in grey rows')
          assert.isAtMost(passed ?? 0, wheel * slack, 'the messages passed are no more than the wheel turned')
        }
      }).pipe(Effect.scoped, Effect.provide(platform)),
    // A dev session of its own and an import of 6,000 messages before the 240 turns of the wheel, or twice that.
    180_000,
  )
})
