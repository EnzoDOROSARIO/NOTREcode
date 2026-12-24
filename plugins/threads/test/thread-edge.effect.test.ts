// @vitest-environment happy-dom
import type { Component } from '@effect/ui'
import { HtmlLocator, HtmlScene } from '@effect/ui/html/testing'
import { Locator } from '@effect/ui/testing'
import { describe, it } from '@effect/vitest'
import { TextKit } from '@notrecode/runtime-contracts/text'
import type { ThreadBandView } from '@notrecode/runtime-contracts/thread-bands'
import { Effect } from 'effect'
import { lineViews } from '../src/ui/line-views.ts'
import { ThreadEdge, ThreadEdgeEvents } from '../src/ui/thread-edge.ts'

/**
 * The buttons on the composer's top edge (plans/work/web-thread-ux.md RM-6): the way back to the newest message, which
 * counts what arrived since, and what failed or needs the person by its name.
 */

const edge = Locator.attr('data-part', 'thread-edge')
const urgent = Locator.attr('id', 'urgent')
const said = (key: string) => Locator.attr('data-announced', key)
const band = (id: string, state: ThreadBandView['state'], text: string): ThreadBandView => ({ id, title: id, state, text })
const quiet = band('goals.goal', 'quiet', '1 goal paused')
const live = band('processes.processes', 'live', '1 process running')
const failed = band('checks.checks', 'failed', 'Checks failed')

/** Each case is its own thread: the page keeps what a thread's bands said last. */
const scene = (threadId: string, views: ReadonlyArray<ThreadBandView>, props: Partial<Component.Props<typeof ThreadEdge>> = {}) => {
  lineViews.of(threadId).publish(views)
  return HtmlScene.make(ThreadEdge, {
    threadId,
    away: true,
    fresh: 0,
    own: false,
    going: '',
    working: '',
    open: false,
    bottomId: 'bottom',
    urgentId: 'urgent',
    controls: 'status',
    messages: null,
    back: null,
    ...props,
  })
}

describe("the composer's edge", () => {
  it.effect('back in the messages, one button says how many are new and goes to the newest', () =>
    Effect.gen(function* () {
      const s = yield* scene('e-new', [quiet, live], { fresh: 2, working: 'Working' })

      s.expect(edge).toHaveAttribute('data-away', '')
      s.expect(Locator.attr('id', 'bottom')).toHaveText('2 new since you scrolled up')
      s.expect(urgent).toBeAbsent()
      s.click(HtmlLocator.role('button', { name: '2 new since you scrolled up: back to the newest message' })).emitted(ThreadEdgeEvents.Returned())
    }),
  )

  it.effect('back in the messages, one press goes to the own last message; at the newest one it is away', () =>
    Effect.gen(function* () {
      const s = yield* scene('e-own', [], { own: true })
      const own = Locator.attr('data-part', 'thread-own')

      s.expect(own).toHaveText('Your last message')
      s.click(own).emitted(ThreadEdgeEvents.WentToOwn())
      s.props(current => ({ ...current, away: false }))
      s.expect(own).toBeAbsent()
      s.props(current => ({ ...current, away: true, own: false }))
      s.expect(own).toBeAbsent()
    }),
  )

  it.effect('a jump under way says what it waits for, also when asked for at the newest message, and can be ended', () =>
    Effect.gen(function* () {
      const s = yield* scene('e-going', [], { own: true, away: false, going: 'Going to the message: waiting for the server' })

      s.expect(edge).toHaveAttribute('data-away', '')
      s.expect(Locator.attr('data-part', 'thread-going')).toHaveText('Going to the message: waiting for the server')
      s.expect(said('going')).toHaveText('Going to the message: waiting for the server')
      s.click(Locator.attr('id', 'bottom')).emitted(ThreadEdgeEvents.Returned())
    }),
  )

  it.effect('what failed is named beside it and opens Status; what runs or is quiet is not', () =>
    Effect.gen(function* () {
      const s = yield* scene('e-failed', [quiet, live, failed])

      s.expect(urgent).toHaveText('Checks failed')
      s.expect(urgent).toHaveAttribute('aria-expanded', 'false')
      s.expect(urgent).toHaveAttribute('aria-controls', 'status')
      s.click(urgent).emitted(ThreadEdgeEvents.PressedStatus())
      s.keydown(urgent, 'Escape').expectIgnored()
    }),
  )

  it.effect('each is announced once: that messages are new without the count, and what needs the person', () =>
    Effect.gen(function* () {
      const s = yield* scene('e-said', [failed], { fresh: 2 })

      s.expect(said('new')).toHaveText('New messages below')
      s.expect(said('urgent')).toHaveText('Checks failed')
      s.props(current => ({ ...current, fresh: 3 }))
      s.expect(said('new')).toHaveText('New messages below')
    }),
  )

  it.effect('at the newest message there is no way back to draw, and what failed stays for zen mode only', () =>
    Effect.gen(function* () {
      const s = yield* scene('e-newest', [failed], { away: false })

      s.expect(Locator.attr('id', 'bottom')).toBeAbsent()
      s.expect(urgent).toHaveText('Checks failed')
      s.expect(said('new')).toHaveText('')
    }),
  )

  it.effect('Your messages stands there only where it is asked for, and Back names in its hint the message it returns to', () =>
    Effect.gen(function* () {
      const messages = Locator.attr('data-part', 'messages-open')
      const back = Locator.attr('data-part', 'jump-back')
      const s = yield* scene('e-jumps', [], { away: false })
      s.expect(messages).toBeAbsent()
      s.expect(back).toBeAbsent()

      const at = new Date(2026, 10, 20, 9, 41).getTime()
      s.props(current => ({ ...current, messages: { id: 'open', open: true, count: 14 }, back: { at, now: at + 60_000 } }))
      s.expect(messages).toHaveAttribute('aria-expanded', 'true')
      s.expect(messages).toHaveText('Your messages14')
      s.click(messages).emitted(ThreadEdgeEvents.PressedMessages())
      s.expect(back).toHaveText('Back to where you were')
      s.expect(back).toHaveAttribute('data-tip', `The message of ${TextKit.time({ at })}`)
      s.click(back).emitted(ThreadEdgeEvents.PressedBack())
      s.props(current => ({ ...current, back: { at, now: at + 86_400_000 } }))
      s.expect(back).toHaveAttribute('data-tip', `The message of yesterday, ${TextKit.time({ at })}`)
    }),
  )

  it.effect('the count says since when beside one other button, and only how many beside two', () =>
    Effect.gen(function* () {
      const bottom = Locator.attr('id', 'bottom')
      const messages = { id: 'open', open: false, count: 14 }
      const s = yield* scene('e-full', [], { fresh: 160, messages })
      s.expect(bottom).toHaveText('160 new since you scrolled up')
      s.props(current => ({ ...current, back: { at: 0, now: 0 } }))
      s.expect(bottom).toHaveText('160 new')
      s.expect(bottom).toHaveAttribute('aria-label', '160 new since you scrolled up: back to the newest message')
    }),
  )
})
