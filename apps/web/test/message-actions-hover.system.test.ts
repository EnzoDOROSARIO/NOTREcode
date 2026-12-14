import { assert, describe, it } from '@effect/vitest'
import type { Page } from '@playwright/test'
import { Effect, Path, Schema } from 'effect'
import { fill, openSession, phone, platform, press, seeAttached, seeText } from '@notrecode/web-testing'

/**
 * Owner 2026-12-12: since the timeline took dshfiles' rhythm, an earlier message's actions (time, Comment, Copy) hang in
 * a zero-height row; centred on that row, they rose half over the bubble. dshfiles hangs them 6 px under the bubble at its
 * trailing edge (MessageItem.module.css).
 */

const longLine = 'Three new problems turned up while checking the queue, and each one reaches the far edge of the column so that nothing hangs over it.'

const script = JSON.stringify([
  { text: ['First answer.'] },
  { text: ['Looking at it.'], toolCalls: [{ name: 'demo_write', params: { text: 'note' } }] },
  { text: ['Done.'] },
  { text: [longLine] },
  { text: ['Short reply.'] },
])

/**
 * Every message's action buttons and every message's words or bubble, as laid out (shown or not: a hidden row still takes
 * its box, and hovering only shows it), with the buttons that intersect another message's content.
 */
const overlaps = (page: Page) =>
  Effect.promise(() =>
    page.evaluate(() => {
      const turns = [...document.querySelectorAll<HTMLElement>('#messages [data-turn="user"], #messages [data-turn="agent"]')]
      const content = turns.flatMap(turn => {
        const box = turn.firstElementChild?.getBoundingClientRect()
        return box === undefined ? [] : [{ turn, box }]
      })
      const rows = turns.map(turn => ({ turn, rows: [...turn.querySelectorAll<HTMLElement>(':scope > [data-part="message-actions"]')] }))
      const hits = rows.flatMap(({ turn, rows: own }) =>
        own.flatMap(row =>
          [...row.children].flatMap(child => {
            const box = child.getBoundingClientRect()
            return content
              .filter(other => other.turn !== turn)
              .filter(other => box.left < other.box.right && box.right > other.box.left && box.top < other.box.bottom && box.bottom > other.box.top)
              .map(other => `${turn.getAttribute('data-turn')} row over ${other.turn.getAttribute('data-turn')}: ${other.turn.textContent?.slice(0, 40)}`)
          }),
        ),
      )
      return { turns: turns.length, rowsPerTurn: rows.map(each => each.rows.length), hits }
    }),
  )

/**
 * An agent's message the turn goes on after (its tool row below), and its action buttons and the next block, as drawn
 * while the message is hovered. Owner 2026-12-12: such a row hung at the far right over the next block (a subagent card).
 */
const measureAgent = (page: Page) =>
  Effect.promise(() =>
    page.evaluate(() => {
      const turn = [...document.querySelectorAll<HTMLElement>('#messages [data-turn="agent"]')].find(each => each.textContent?.includes('Looking at it.'))
      const next = turn?.nextElementSibling?.getBoundingClientRect()
      const words = turn?.firstElementChild?.getBoundingClientRect()
      const buttons = [...(turn?.querySelectorAll<HTMLElement>('[data-part="message-actions"] > *') ?? [])].map(element => element.getBoundingClientRect())
      return {
        nextTag: turn?.nextElementSibling?.getAttribute('data-turn') ?? turn?.nextElementSibling?.tagName ?? null,
        nextTop: next?.top ?? 0,
        wordsBottom: words?.bottom ?? 0,
        wordsLeft: words?.left ?? 0,
        tops: buttons.map(box => box.top),
        bottoms: buttons.map(box => box.bottom),
        lefts: buttons.map(box => box.left),
      }
    }),
  )

/**
 * Owner 2026-12-14: every send flickered for half a second, the message drawn twice and then jumping into place.
 * Starts recording: after each DOM change, the bubbles holding `text`, by a number that names each node. */
const record = (page: Page, text: string) =>
  Effect.promise(() =>
    page.evaluate(wanted => {
      const ids = new WeakMap<Element, number>()
      let named = 0
      const frames: Array<ReadonlyArray<{ readonly node: number; readonly index: number; readonly above: string }>> = []
      const messages = document.querySelector('#messages')
      const take = () => {
        // Its place among every row drawn (date lines included), so a line slipped in above it counts as a jump.
        const turns = [...document.querySelectorAll('#messages [data-turn="user"]')].filter(turn => (turn.textContent ?? '').includes(wanted))
        frames.push(
          turns.map(turn => {
            if (!ids.has(turn)) {
              named += 1
              ids.set(turn, named)
            }
            const siblings = [...(turn.parentElement?.children ?? [])]
            return {
              node: ids.get(turn) ?? 0,
              index: siblings.indexOf(turn),
              above: siblings
                .slice(0, siblings.indexOf(turn))
                .map(each => each.getAttribute('data-turn') ?? each.getAttribute('data-part') ?? each.tagName)
                .join(','),
            }
          }),
        )
        document.documentElement.setAttribute('data-send-frames', JSON.stringify(frames))
      }
      const observer = new MutationObserver(take)
      if (messages !== null) observer.observe(messages, { childList: true, subtree: true, characterData: true, attributes: true })
    }, text),
  )

const Frames = Schema.Array(Schema.Array(Schema.Struct({ node: Schema.Number, index: Schema.Number, above: Schema.String })))

const frames = (page: Page) =>
  Effect.promise(() => page.evaluate(() => document.documentElement.getAttribute('data-send-frames') ?? '[]')).pipe(
    Effect.map(Schema.decodeUnknownSync(Schema.fromJsonString(Frames))),
  )

/** The person's message's bubble and its action buttons, as drawn while the message is hovered. */
const measure = (page: Page) =>
  Effect.promise(() =>
    page.evaluate(() => {
      const turn = document.querySelector<HTMLElement>('#messages [data-turn="user"]')
      const bubble = turn?.firstElementChild?.getBoundingClientRect()
      const buttons = [...(turn?.querySelectorAll<HTMLElement>('[data-part="message-actions"] > *') ?? [])].map(element => element.getBoundingClientRect())
      return { bubbleBottom: bubble?.bottom ?? 0, bubbleRight: bubble?.right ?? 0, tops: buttons.map(box => box.top), rights: buttons.map(box => box.right) }
    }),
  )

describe('web: a message’s hover actions sit under its bubble', () => {
  it.layer(platform, { excludeTestServices: true })(it => {
    it.effect(
      'a person’s message’s time, Comment and Copy show below its bubble, and an agent’s stay under its words, never over the next block or another message, on a desktop and a phone',
      () =>
        Effect.gen(function* () {
          const path = yield* Path.Path
          const project = path.resolve(import.meta.dirname, '..')
          const { open, openAt, paths } = yield* openSession(script, { devArgs: ['--project', project] })
          const viewport = { name: 'desktop', width: 1280, height: 900 } as const
          // A lander's first page load waits on a cold compile of the web app; the second finds it built.
          const page = yield* open(viewport).pipe(Effect.catchDefect(() => open(viewport)))
          // A person's message is never the last answer, so its row only shows on hover.
          yield* fill(page, '#message-draft', 'First question')
          yield* press(page, '#message-draft', 'Enter')
          yield* seeText(page, '#messages', 'First answer.')
          yield* seeAttached(page, '#run-state[data-state="completed"]')
          yield* Effect.promise(() => page.locator('#messages [data-turn="user"]').first().hover())
          yield* Effect.promise(() => page.waitForTimeout(300))
          const drawn = yield* measure(page)
          assert.isAbove(drawn.tops.length, 0, 'the row has its buttons')
          for (const top of drawn.tops) assert.isAtLeast(top, drawn.bubbleBottom + 2, 'no button rises over the bubble')
          for (const right of drawn.rights) assert.isAtMost(right, drawn.bubbleRight + 1, 'the row stays at the bubble’s trailing edge')

          // An agent's message followed by its tool row: the row sits on its own line under the words, at their leading edge.
          // A send after a finished turn: the page records the person's bubbles at every change until the turn ends,
          // and the sent message is one node, at one place, with what is above it unchanged.
          yield* record(page, 'Second question')
          yield* fill(page, '#message-draft', 'Second question')
          yield* press(page, '#message-draft', 'Enter')
          yield* Effect.promise(() => page.locator('#approve').click({ timeout: 45_000 }))
          yield* seeText(page, '#messages', 'Done.')
          yield* seeAttached(page, '#run-state[data-state="completed"]')
          const sent = (yield* frames(page)).filter(frame => frame.length > 0)
          assert.isAbove(sent.length, 0, 'the sent message was drawn')
          assert.deepStrictEqual(
            sent.filter(frame => frame.length > 1),
            [],
            `never two bubbles at once (${sent.length} frames)`,
          )
          assert.strictEqual(new Set(sent.map(frame => frame[0]?.node)).size, 1, `one node from the press on: ${JSON.stringify(sent)}`)
          assert.strictEqual(new Set(sent.map(frame => frame[0]?.above)).size, 1, `one place from the press on: ${JSON.stringify(sent)}`)
          // The finished turn folds its work away: open it to reach the message before the tool row.
          yield* Effect.promise(() => page.locator('[data-part="fold"][aria-expanded="false"]').last().click())
          yield* Effect.promise(() => page.locator('#messages [data-turn="agent"]', { hasText: 'Looking at it.' }).first().hover())
          yield* Effect.promise(() => page.waitForTimeout(300))
          const agent = yield* measureAgent(page)
          assert.isAbove(agent.tops.length, 0, 'the agent row has its buttons')
          assert.notStrictEqual(agent.nextTag, 'user', 'the next block is the turn going on, not a person’s message')
          for (const top of agent.tops) assert.isAtLeast(top, agent.wordsBottom, 'no button rises over the words')
          for (const bottom of agent.bottoms) assert.isAtMost(bottom, agent.nextTop, 'no button floats over the next block')
          for (const left of agent.lefts) assert.isBelow(left, agent.wordsLeft + 200, 'the row stays at the words’ leading edge')

          // Owner 2026-12-14: a person's row hung over the reply's first line when that line reached the bubble's edge.
          // One row per message, under it, never over another message, on a desktop and a phone.
          yield* fill(page, '#message-draft', 'Why is the list duplicated?')
          yield* press(page, '#message-draft', 'Enter')
          yield* seeText(page, '#messages', 'reaches the far edge')
          yield* seeAttached(page, '#run-state[data-state="completed"]')
          yield* fill(page, '#message-draft', 'Thanks')
          yield* press(page, '#message-draft', 'Enter')
          yield* seeText(page, '#messages', 'Short reply.')
          yield* seeAttached(page, '#run-state[data-state="completed"]')
          yield* Effect.promise(() => page.locator('#messages [data-turn="user"]', { hasText: 'Why is the list duplicated?' }).first().hover())
          yield* Effect.promise(() => page.waitForTimeout(300))
          const wide = yield* overlaps(page)
          yield* paths.shoot(page, 'desktop-message-actions-long-line.png')
          assert.isAtLeast(wide.turns, 6)
          assert.isTrue(
            wide.rowsPerTurn.every(count => count <= 1),
            `never two action rows for one message: ${JSON.stringify(wide.rowsPerTurn)}`,
          )
          assert.deepStrictEqual(wide.hits, [], 'no action row lies over another message')
          const at = new URL(page.url())
          const small = yield* openAt(phone, `${at.pathname}${at.search}`)
          yield* seeText(small, '#messages', 'Short reply.')
          yield* Effect.promise(() =>
            small.locator('#messages [data-turn="user"]', { hasText: 'Why is the list duplicated?' }).first().scrollIntoViewIfNeeded(),
          )
          const narrow = yield* overlaps(small)
          yield* paths.shoot(small, 'phone-message-actions-long-line.png')
          assert.deepStrictEqual(narrow.hits, [], 'no action row lies over another message on a phone')
        }).pipe(Effect.scoped),
      300_000,
    )
  })
})
