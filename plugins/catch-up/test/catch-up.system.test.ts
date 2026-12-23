import { assert, describe, it } from '@effect/vitest'
import { Effect, Schedule, Schema } from 'effect'
import type { Page } from '@playwright/test'
import { DevSession, fill, seeAttached, seeText, SessionLayer, type Viewport } from '@notrecode/web-testing'

/**
 * A thread whose turns ran while no page showed it, where only a real browser lays out and scrolls the pane. One session
 * holds every case; each reads a thread of its own, put in place through the server with the reader's place in it.
 *
 * The catch-up plugin (on by default): the thread opens on the "Since you left" line, not at its end; a row pinned to the
 * pane's foot says what happened (turns, tool calls, how it ended, the last answer's first line); Jump to latest goes to
 * the end and J comes back to the line. Nothing new, or a reply read as it arrives, draws no line, no row, and moves
 * nothing; replies that came while the tab was hidden get both when it is back; a reader away for 50 turns (more than the
 * loaded tail) lands on the line read back from older pages; a phone's row quotes a long answer's first line without
 * overflowing.
 *
 * The turn rail's hover card opens over that row and stays inside the window.
 *
 * The line is the thread view's own (Discord's new-messages line, Zulip's "where you land"): with the plugin off, the
 * thread still opens on it and only the row goes. That case disables the plugin, so it runs last.
 */

const desktop: Viewport = { name: 'desktop', width: 1280, height: 800 }
/** Short, so the row over a tall draft reaches the marks, which the rail draws in the middle of its height. */
const short: Viewport = { name: 'desktop', width: 1280, height: 640 }
const phone: Viewport = { name: 'phone', width: 390, height: 844, touch: true }

const long = (title: string) => [title, ...Array.from({ length: 18 }, (_, line) => `${title}, line ${String(line + 1)}.`)].join('\n\n')

const awayTurns = (round: string) => [
  { toolCalls: [{ id: `${round}-1`, name: 'fs_read', params: { path: 'package.json', limit: 3 } }] },
  { text: [long(`Wrote the first notes (${round})`)] },
  { toolCalls: [{ id: `${round}-2`, name: 'fs_read', params: { path: 'package.json', limit: 3 } }] },
  { text: [long(`Wrote the second notes (${round})`)] },
  { text: [`${round}: all three turns are done.\n\nDetails below.`] },
]
const away = ['Keep going', 'And the second notes', 'Wrap up']

const longLine = `The last answer is one very long first line ${'that keeps going '.repeat(24)}until it ends.`
const awayCount = 50

/** The model's answers, in the order the cases take them. */
const script = JSON.stringify([
  // Three unseen turns, twice.
  { text: [long('First answer')] },
  ...awayTurns('away'),
  ...awayTurns('again'),
  // The cases a reader meets.
  { text: ['Short first answer.'] },
  { text: ['Read as it arrived.'] },
  { text: ['Arrived while hidden.'] },
  ...Array.from({ length: awayCount }, (_, turn) => ({ text: [`Away answer ${String(turn + 1)}.`] })),
  { text: [`${longLine}\n\nA second line the row never shows.`] },
  // The turn rail's card.
  ...['First', 'Second', 'Third', 'Fourth'].map(nth => ({ text: [long(`${nth} rail answer`)] })),
  // The plugin off.
  ...['First', 'Second', 'Third'].map(nth => ({ text: [long(`${nth} plain answer`)] })),
])

const Created = Schema.Struct({ id: Schema.String })
const Seen = Schema.Struct({ seq: Schema.Number })

/** This plugin's own folder, which the turns read a file of. */
const project = import.meta.dirname.replace(/\/test$/u, '')

const at = (thread: string) => `/?panel=p1&view=thread&thread=${thread}`

const turn = (thread: string, text: string) =>
  Effect.gen(function* () {
    const { invoke } = yield* DevSession
    yield* invoke('messages.send', { thread, parts: [{ _tag: 'Text', text }] })
    yield* invoke('agent.run', { threadId: thread, wait: true })
  })

const takeTurns = (thread: string, texts: ReadonlyArray<string>) => Effect.forEach(texts, text => turn(thread, text), { discard: true })

/** A thread on this plugin's folder whose first turn was read to its end. */
const readThread = (title: string) =>
  Effect.gen(function* () {
    const { invoke } = yield* DevSession
    const { id } = yield* Schema.decodeUnknownEffect(Created)(yield* invoke('threads.create', { title, project }))
    yield* turn(id, title)
    yield* invoke('threads.see', { thread: id, seq: 2 })

    return id
  })

const seen = (thread: string) =>
  Effect.flatMap(DevSession, ({ invoke }) => Effect.flatMap(invoke('threads.seen', { thread }), Schema.decodeUnknownEffect(Seen)))
const readTo = (thread: string, seq: number) =>
  seen(thread).pipe(Effect.repeat({ until: found => found.seq >= seq, schedule: Schedule.spaced('100 millis') }), Effect.timeout('10 seconds'))

/** The pane moved until the line sits at its top. */
const seeLineOnTop = (page: Page) =>
  Effect.promise(() =>
    page.waitForFunction(() => {
      const scroller = document.querySelector<HTMLElement>('[id^="thread-scroll"]')
      const line = document.querySelector('[data-part="since"]')
      if (scroller === null || line === null) return false
      const offset = line.getBoundingClientRect().top - scroller.getBoundingClientRect().top
      return offset >= 0 && offset < 120
    }),
  )

/** Where the line sits in its pane, and whether the pane is at its newest message (the column runs bottom-up). */
const place = (page: Page) =>
  Effect.promise(() =>
    page.evaluate(() => {
      const scroller = document.querySelector<HTMLElement>('[id^="thread-scroll"]')
      const line = document.querySelector('[data-part="since"]')
      return {
        line: line === null ? null : Number(line.getAttribute('data-seq') ?? '0'),
        offset: line === null || scroller === null ? 0 : line.getBoundingClientRect().top - scroller.getBoundingClientRect().top,
        atBottom: (scroller?.scrollTop ?? 0) > -40,
        rows: document.querySelectorAll('[data-message-id]').length,
      }
    }),
  )

/**
 * The page as a hidden tab sees itself, then back in view (`visibilitychange`, as the browser sends it). `awayMinutes`
 * is how long the tab stayed hidden: the page's clock reads that much later as it comes back, since only an absence of
 * two minutes or more is leaving.
 */
const setHidden = (page: Page, hidden: boolean, awayMinutes = 0) =>
  Effect.promise(() =>
    page.evaluate(
      ({ value, minutes }) => {
        // The page's own clock (WallClock reads it), shifted for the one visibilitychange.
        const clock = window.Date
        const now = clock.now
        clock.now = () => now() + minutes * 60_000
        Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => (value ? 'hidden' : 'visible') })
        document.dispatchEvent(new Event('visibilitychange'))
        clock.now = now
      },
      { value: hidden, minutes: awayMinutes },
    ),
  )

describe('web: what ran while you were away', () => {
  it.layer(SessionLayer({ script, devArgs: ['--project', project], artifacts: `${project}/artifacts` }), {
    excludeTestServices: true,
    timeout: '90 seconds',
  })(it => {
    it.effect(
      'opens a thread with three unseen turns on the "Since you left" line, with the recap row, Jump to latest and J',
      () =>
        Effect.gen(function* () {
          const { openAt, pageErrors, paths } = yield* DevSession
          const thread = yield* readThread('First question')
          yield* takeTurns(thread, away)

          const back = yield* openAt(desktop, at(thread))
          yield* seeAttached(back, '[data-catch-up-phase="landed"]')
          yield* seeText(back, '[data-catch-up="recap"]', '3 turns · 2 tool calls')
          yield* seeText(back, '[data-catch-up="recap"]', 'away: all three turns are done.')
          const landed = yield* place(back)
          assert.isNotNull(landed.line, 'the line is drawn')
          assert.isFalse(landed.atBottom, 'the pane did not open at its end')
          assert.isTrue(landed.offset >= 0 && landed.offset < 120, `the line sits at the top of the pane (${String(landed.offset)} px)`)
          yield* paths.shoot(back, 'desktop-landed.png')

          yield* Effect.promise(() => back.locator('[data-catch-up="latest"]').click())
          yield* Effect.promise(() => back.waitForFunction(() => (document.querySelector<HTMLElement>('[id^="thread-scroll"]')?.scrollTop ?? -1) > -40))
          yield* seeAttached(back, '[data-catch-up="new"]')
          yield* paths.shoot(back, 'desktop-latest.png')
          yield* Effect.promise(() => back.keyboard.press('j'))
          yield* seeLineOnTop(back)
          yield* Effect.promise(() => back.close())

          // Three more turns while away, then the phone opens on the newer line.
          yield* takeTurns(thread, away)
          const onPhone = yield* openAt(phone, at(thread))
          yield* seeAttached(onPhone, '[data-catch-up-phase="landed"]')
          yield* seeText(onPhone, '[data-catch-up="recap"]', '3 turns')
          const phoneLanded = yield* place(onPhone)
          assert.isFalse(phoneLanded.atBottom, 'the phone opens on the line too')
          yield* paths.shoot(onPhone, 'phone-landed.png')
          yield* Effect.promise(() => onPhone.close())
          assert.deepStrictEqual(pageErrors, [])
        }).pipe(Effect.scoped),
      // Two page opens and seven scripted turns.
      60_000,
    )

    it.effect(
      'nothing new, a reply read live, replies missed while hidden, 50 turns away and a phone with a long answer',
      () =>
        Effect.gen(function* () {
          const { openAt, pageErrors, paths } = yield* DevSession
          const thread = yield* readThread('Short question')

          // Nothing new: the thread opens at its end, with no line and no row.
          const first = yield* openAt(desktop, at(thread))
          yield* seeText(first, '#messages', 'Short first answer.')
          yield* seeAttached(first, '[data-catch-up-phase="quiet"]')
          const quiet = yield* place(first)
          assert.isNull(quiet.line, 'no line')
          assert.isTrue(quiet.atBottom, 'at the end')

          // A reply that arrives while the thread is in view: no line, no row, no scroll.
          yield* turn(thread, 'Go on')
          yield* seeText(first, '#messages', 'Read as it arrived.')
          yield* readTo(thread, 4)
          const live = yield* place(first)
          assert.isNull(live.line, 'a reply read as it arrives draws no line')
          assert.isTrue(live.atBottom, 'the pane stays at its end')
          assert.strictEqual(yield* Effect.promise(() => first.locator('[data-catch-up="recap"]').count()), 0, 'no row')

          // Replies while the tab is hidden a while: the line and the row are there when it comes back.
          yield* setHidden(first, true)
          yield* turn(thread, 'Keep going while I am away')
          yield* seeText(first, '#messages', 'Arrived while hidden.')
          yield* setHidden(first, false, 3)
          yield* seeAttached(first, '[data-part="since"]')
          yield* seeText(first, '[data-catch-up="recap"]', '1 turn')
          yield* seeText(first, '[data-catch-up="recap"]', 'Arrived while hidden.')
          yield* Effect.promise(() => first.close())
          const before = yield* seen(thread)

          // 50 turns away: more than the loaded tail of 80 messages. The thread opens on the line read back from there.
          yield* Effect.forEach(
            Array.from({ length: awayCount }, (_, at) => `Away ${String(at + 1)}`),
            text => turn(thread, text),
            { discard: true },
          )
          const back = yield* openAt(desktop, at(thread))
          const landedFar = yield* Effect.promise(() =>
            back
              .waitForSelector('[data-catch-up-phase="landed"]', { state: 'attached', timeout: 45_000 })
              .then(() => true)
              .catch(() => false),
          )
          if (!landedFar) {
            const state = yield* Effect.promise(() =>
              back.evaluate(() => ({
                phase: [...document.querySelectorAll('[data-catch-up-phase]')].map(host => host.getAttribute('data-catch-up-phase')),
                line: document.querySelector('[data-part="since"]')?.getAttribute('data-seq') ?? null,
                rows: document.querySelectorAll('[data-message-id]').length,
              })),
            )
            return assert.fail(`the far thread did not land: ${JSON.stringify(state)}`)
          }
          yield* seeText(back, '[data-catch-up="recap"]', `${String(awayCount)} turns`)
          yield* seeLineOnTop(back)
          const far = yield* place(back)
          assert.strictEqual(far.line, before.seq, 'the line marks the place, not the oldest loaded message')
          assert.isAbove(far.rows, 2 * awayCount, 'every row after the line is drawn')
          assert.isFalse(far.atBottom)
          yield* seeText(back, '[data-message-id]', 'Arrived while hidden.')
          yield* paths.shoot(back, 'desktop-far-back.png')
          yield* Effect.promise(() => back.close())

          // One more turn away, then the phone: the row quotes the long first line only and never overflows the pane.
          yield* turn(thread, 'One last thing')
          const onPhone = yield* openAt(phone, at(thread))
          yield* seeAttached(onPhone, '[data-catch-up-phase="landed"]')
          yield* seeText(onPhone, '[data-catch-up="recap"]', 'The last answer is one very long first line')
          const row = yield* Effect.promise(() =>
            onPhone.locator('[data-catch-up="bar"]').evaluate(bar => ({
              text: bar.textContent ?? '',
              overflow: bar.scrollWidth - bar.clientWidth,
              right: bar.getBoundingClientRect().right,
              height: bar.getBoundingClientRect().height,
            })),
          )
          assert.notInclude(row.text, 'A second line the row never shows')
          assert.isAtMost(row.overflow, 0, 'the row does not scroll sideways')
          assert.isAtMost(row.right, phone.width, 'the row fits the phone')
          assert.isBelow(row.height, 100, 'two lines at most')
          yield* paths.shoot(onPhone, 'phone-long-answer.png')
          yield* Effect.promise(() => onPhone.close())
          assert.deepStrictEqual(pageErrors, [])
        }).pipe(Effect.scoped),
      // Three page opens and 54 scripted turns.
      180_000,
    )

    it.effect(
      'a hovered mark card draws above the catch-up bar and inside the window',
      () =>
        Effect.gen(function* () {
          const { openAt, pageErrors, paths } = yield* DevSession
          const thread = yield* readThread('Rail question')
          yield* takeTurns(thread, away)

          const back = yield* openAt(short, at(thread))
          yield* seeAttached(back, '[data-catch-up-phase="landed"]')
          yield* seeText(back, '[data-catch-up="recap"]', 'Since you left')
          yield* Effect.promise(() => back.locator('[data-turn-mark]').first().waitFor({ state: 'attached', timeout: 10_000 }))
          // A tall draft lifts the pane's foot (where the catch-up bar sticks) up to the rail, so a mark's card crosses it.
          yield* fill(back, '#message-draft', Array.from({ length: 20 }, (_, line) => `draft line ${String(line + 1)}`).join('\n'))
          yield* Effect.promise(() => back.locator('[data-catch-up="bar"]').waitFor({ state: 'visible', timeout: 5_000 }))

          // Hover the lowest mark whose card crosses the catch-up bar; the card's paint order is what the test reads.
          const overlapped = yield* Effect.promise(async () => {
            const marks = back.locator('[data-turn-mark]')
            const count = await marks.count()
            const info = async () => {
              const card = back.locator('[data-part="turn-card"]:visible').first()
              return card
                .evaluate(element => {
                  const box = element.getBoundingClientRect()
                  const bar = document.querySelector('[data-catch-up="bar"]')?.getBoundingClientRect()
                  const overlap =
                    bar === undefined
                      ? null
                      : {
                          left: Math.max(box.left, bar.left),
                          right: Math.min(box.right, bar.right),
                          top: Math.max(box.top, bar.top),
                          bottom: Math.min(box.bottom, bar.bottom),
                        }
                  return { box: { left: box.left, right: box.right, top: box.top, bottom: box.bottom }, overlap }
                })
                .catch(() => null)
            }
            for (let index = count - 1; index >= 0; index -= 1) {
              await marks.nth(index).hover()
              await back
                .waitForFunction(
                  () => {
                    const cards = [...document.querySelectorAll('[data-part="turn-card"]')]
                    return cards.some(card => {
                      const style = getComputedStyle(card)
                      return style.visibility === 'visible' && Number(style.opacity) > 0.5 && card instanceof HTMLElement && card.style.top !== ''
                    })
                  },
                  undefined,
                  { timeout: 5_000 },
                )
                .catch(() => undefined)
              const found = await info()
              if (found !== null && found.overlap !== null && found.overlap.right > found.overlap.left && found.overlap.bottom > found.overlap.top)
                return { index, ...found }
            }
            return null
          })
          yield* paths.shoot(back, 'desktop-turn-card.png')
          assert.isNotNull(overlapped, 'a hovered mark card crosses the catch-up bar')

          const paint = yield* Effect.promise(() =>
            back.evaluate(() => {
              const bar = document.querySelector('[data-catch-up="bar"]')
              const card = [...document.querySelectorAll<HTMLElement>('[data-part="turn-card"]')].find(
                element => getComputedStyle(element).visibility === 'visible',
              )
              if (card === undefined || bar === null) return null
              const box = card.getBoundingClientRect()
              const barBox = bar.getBoundingClientRect()
              const x = (Math.max(box.left, barBox.left) + Math.min(box.right, barBox.right)) / 2
              const y = (Math.max(box.top, barBox.top) + Math.min(box.bottom, barBox.bottom)) / 2
              const before = card.style.pointerEvents
              card.style.pointerEvents = 'auto'
              const stack = document.elementsFromPoint(x, y)
              card.style.pointerEvents = before
              const cardAt = stack.findIndex(node => node === card || card.contains(node))
              const barAt = stack.findIndex(node => node === bar || bar.contains(node))
              return {
                cardAt,
                barAt,
                cardAboveBar: cardAt >= 0 && (barAt < 0 || cardAt < barAt),
                inWindow: box.left >= -0.5 && box.right <= window.innerWidth + 0.5 && box.top >= -0.5 && box.bottom <= window.innerHeight + 0.5,
                box: { left: box.left, right: box.right, top: box.top, bottom: box.bottom },
              }
            }),
          )
          assert.isNotNull(paint, 'the card and the catch-up bar are both drawn')
          if (paint === null) return
          assert.isTrue(paint.cardAboveBar, `the preview card draws above the catch-up bar (card at ${String(paint.cardAt)}, bar at ${String(paint.barAt)})`)
          assert.isTrue(paint.inWindow, `the preview card stays inside the window (${JSON.stringify(paint.box)})`)
          yield* Effect.promise(() => back.close())
          assert.deepStrictEqual(pageErrors, [])
        }).pipe(Effect.scoped),
      // One page open, four scripted turns and a sweep over the marks.
      60_000,
    )

    it.effect(
      'a thread opens on the line after turns ran while nobody looked, with the catch-up plugin off',
      () =>
        Effect.gen(function* () {
          const { invoke, openAt, pageErrors } = yield* DevSession
          yield* invoke('plugins.disable', { id: 'catch-up' })
          const thread = yield* readThread('Plain question')
          yield* takeTurns(thread, ['Keep going', 'Wrap up'])

          const back = yield* openAt(desktop, at(thread))
          yield* seeText(back, '[data-part="since"]', 'Since you left')
          yield* seeLineOnTop(back)
          assert.isFalse((yield* place(back)).atBottom, 'the pane did not open at its end')
          assert.strictEqual(yield* Effect.promise(() => back.locator('[data-catch-up="recap"]').count()), 0, 'the recap row is the plugin’s')
          yield* Effect.promise(() => back.close())
          assert.deepStrictEqual(pageErrors, [])
        }).pipe(Effect.scoped),
      // One page open and three scripted turns.
      60_000,
    )
  })
})
