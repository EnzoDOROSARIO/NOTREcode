import { assert, describe, it } from '@effect/vitest'
import type { Page } from '@playwright/test'
import { Console, Effect, Schema } from 'effect'
import { openSession, platform, seeVisible, type Viewport } from '@notrecode/web-plugin/testing'
import { windowLimit } from '../src/ui/message-window.ts'

/**
 * The turn rail covers the whole thread (owner, 2026-12-22: "it doesnt seem to show everything thats available so i cant rly
 * jump from 12h to 1h du matin easily"). The rail used to be built from the messages the page had loaded, so a thread
 * longer than one page showed marks for its newest turns only. It is built from `threads.turns` now, one light row per
 * turn of the whole thread, and a press on a turn the page has not loaded reads the page around it and lands on it.
 *
 * A thread of `turns` turns across two days: each turn a person's question and an answer, twelve minutes apart.
 */

const artifacts = `${import.meta.dirname}/../artifacts`

const turns = 200
const gap = 12 * 60_000

const human = { id: 'local', kind: 'human', installation: null } as const
const agent = { id: 'agent', kind: 'agent', installation: null } as const

/** A `threads.export` document: turn `n` is a person's question and an answer, `gap` apart. */
const exported = (now: number) => {
  const start = now - turns * gap
  const message = (turn: number, author: typeof human | typeof agent, text: string) => ({
    id: `${author.id}${turn}`,
    thread: 'two-days',
    seq: turn * 2 + (author === human ? 1 : 2),
    parts: [{ _tag: 'Text', text }],
    author,
    onBehalfOf: null,
    correlationId: `${author.id}${turn}`,
    at: start + turn * gap + (author === human ? 0 : 1000),
  })
  return {
    format: 'notrecode.threads.export',
    version: 1,
    exportedAt: now,
    thread: {
      id: 'two-days',
      title: 'Two days of turns',
      project: null,
      createdBy: human,
      createdAt: start,
      updatedAt: now,
      archivedAt: null,
      forkedFrom: null,
      importedFrom: null,
    },
    messages: Array.from({ length: turns }, (_, turn) => [
      message(turn, human, `Question ${turn + 1}: does the rail hold the whole thread?`),
      message(turn, agent, `Answer ${turn + 1}: it does, from the first turn to the last.`),
    ]).flat(),
  }
}

const Imported = Schema.Struct({ id: Schema.String })

/** What the rail drew: one mark per time group, with the day each group falls on. */
interface RailReading {
  readonly marks: number
  readonly days: ReadonlyArray<string>
  /** The first turn's own seq, and whether the rail drew it while the page holds only its newest page. */
  readonly first: boolean
}

const readRail = (page: Page) =>
  Effect.promise(() =>
    page.evaluate((): RailReading => {
      const marks = [...document.querySelectorAll<HTMLElement>('[data-part="turn-rail"] [data-turn-seq]')]
      return {
        marks: marks.length,
        days: [...new Set(marks.map(mark => mark.dataset['turnDay'] ?? ''))],
        first: marks.some(mark => mark.dataset['turnSeq'] === '1'),
      }
    }),
  )

/** Where the row holding `text` sits in the transcript's pane, and where it sits a frame later. */
const landed = (page: Page, text: string) =>
  Effect.promise(() =>
    page.evaluate(async words => {
      const frame = () => new Promise<void>(resolve => requestAnimationFrame(() => resolve()))
      const scroller = document.querySelector<HTMLElement>('[id^="thread-scroll"]')
      if (scroller === null) return null
      const row = [...scroller.querySelectorAll<HTMLElement>('[data-turn="user"]')].find(each => each.textContent?.includes(words))
      if (row === undefined) return null
      /** The pane's height, and the row's offset in it: what "in view" means for the assertion. */
      const sliver = () => {
        const pane = scroller.getBoundingClientRect()
        const box = row.getBoundingClientRect()
        return { top: Math.round(box.top - pane.top), height: Math.round(pane.height) }
      }
      // The jump lands the row and the rows around it mount a frame or two later: settle on frames, not on a clock, and
      // only once the row has held its place for six of them.
      let held = 0
      let last = Number.NaN
      for (let attempt = 0; attempt < 180; attempt += 1) {
        await frame()
        const box = sliver()
        held = box.top >= 0 && box.top < box.height && Math.abs(box.top - last) <= 1 ? held + 1 : 0
        last = box.top
        if (held >= 6) break
      }
      const first = sliver()
      await frame()
      await frame()
      return { first, after: sliver() }
    }, text),
  )

describe('web: the turn rail over the whole thread', () => {
  it.layer(platform, { excludeTestServices: true })(it => {
    it.effect(
      'a thread longer than its loaded page shows every one of its turns, and a press on an old one lands on it',
      () =>
        Effect.gen(function* () {
          const { paths, openAt, pageErrors, invoke } = yield* openSession('[]', { artifacts })
          const imported = Schema.decodeUnknownSync(Imported)(
            yield* invoke('threads.import', { document: exported(Date.UTC(2026, 11, 21, 9, 30)), asNew: true }),
          )
          for (const viewport of [
            { name: 'desktop', width: 1280, height: 800 } satisfies Viewport,
            { name: 'phone', width: 390, height: 844, touch: true } satisfies Viewport,
          ]) {
            // The link the thread's Copy link writes: a first load carrying the thread, so no reload can drop it.
            const page = yield* openAt(viewport, `/?panel=p1&view=thread&thread=${encodeURIComponent(imported.id)}`)
            yield* seeVisible(page, `#messages [data-turn="agent"]:has-text("Answer ${turns}:")`, 20_000)
            // The thread's first turn, which the page has not loaded: the rail's read covers it.
            yield* seeVisible(page, '[data-part="turn-rail"] [data-turn-seq="1"]', 20_000)

            const rail = yield* readRail(page)
            // The numbers, for the change's description: what the rail drew on this host and browser.
            yield* Console.log(`rail ${viewport.name}: ${JSON.stringify(rail)}`)
            // The page holds its newest page of messages only, and the thread is forty hours long.
            assert.isTrue(rail.first, 'the rail holds the thread’s first turn, which the page has not loaded')
            assert.isAtLeast(rail.marks, 2, 'the rail drew its time groups')
            assert.isAtLeast(rail.days.length, 2, `the rail spans the thread's two days (drew ${rail.days.join(', ')})`)

            // A mark of several turns names the time it covers inside its card, two days and two times included.
            if (viewport.name === 'desktop') {
              const mark = page.locator('[data-part="turn-rail"] [data-turn-seq="1"]')
              yield* Effect.promise(() => mark.hover())
              const card = mark.locator('[data-part="turn-card"]')
              yield* Effect.promise(() => card.waitFor({ state: 'visible' }))
              assert.match(yield* Effect.promise(() => card.innerText()), /\d+ turns · .*\d+:\d\d.*–.*\d+:\d\d/u)
              const out = yield* Effect.promise(() =>
                card.evaluate(box => {
                  const right = box.getBoundingClientRect().right
                  return [...box.querySelectorAll('span')].filter(each => each.getBoundingClientRect().right > right).map(each => each.textContent)
                }),
              )
              assert.deepStrictEqual(out, [], 'the card holds its own words')
              yield* paths.shoot(page, 'turn-rail/range-card-desktop.png')
            }

            // A press on the oldest group: the page reads the messages around it and lands on the turn.
            yield* Effect.promise(() => page.locator('[data-part="turn-rail"] [data-turn-seq="1"]').click())
            yield* seeVisible(page, '#messages [data-turn="user"]:has-text("Question 1:")', 20_000)
            const landing = yield* landed(page, 'Question 1:')
            assert.notStrictEqual(landing, null, 'the pressed turn is drawn')
            if (landing === null) return
            assert.isAtLeast(landing.first.top, 0, `the turn landed in the pane (top ${String(landing.first.top)})`)
            assert.isBelow(landing.first.top, landing.first.height, `the turn landed in view (top ${String(landing.first.top)})`)
            // The jump reads the page around the turn and draws it, instead of every row between it and the newest message:
            // the whole thread is 400 rows, and the page keeps at most `windowLimit` of them.
            const drawn = yield* Effect.promise(() => page.locator('#messages [data-turn]').count())
            yield* Console.log(`rail ${viewport.name}: landed after ${String(drawn)} drawn rows`)
            assert.isAtMost(drawn, windowLimit, `the jump drew ${String(drawn)} rows for a thread of ${String(turns * 2)}`)
            // No jump afterwards: two frames later the row sits where the press put it.
            assert.isAtMost(Math.abs(landing.after.top - landing.first.top), 1, 'the view stays where the jump landed it')

            yield* paths.shoot(page, `turn-rail/rail-${viewport.name}.png`)
            assert.deepStrictEqual(pageErrors, [], 'no page errors')
            yield* Effect.promise(() => page.close())
          }
        }).pipe(Effect.scoped),
      // Boots the dev server and Chromium, imports a 400-message thread over two days, then lands on its first turn.
      240_000,
    )
  })
})
