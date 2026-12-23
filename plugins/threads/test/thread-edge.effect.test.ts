// @vitest-environment happy-dom
import { HtmlLocator, HtmlScene } from '@effect/ui/html/testing'
import { Locator } from '@effect/ui/testing'
import { describe, it } from '@effect/vitest'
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
const scene = (threadId: string, views: ReadonlyArray<ThreadBandView>, props: { away?: boolean; fresh?: number; working?: string; open?: boolean } = {}) => {
  lineViews.of(threadId).publish(views)
  return HtmlScene.make(ThreadEdge, {
    threadId,
    away: true,
    fresh: 0,
    working: '',
    open: false,
    bottomId: 'bottom',
    urgentId: 'urgent',
    controls: 'status',
    ...props,
  })
}

describe("the composer's edge", () => {
  it.effect('back in the messages, one button says how many are new and goes to the newest', () =>
    Effect.gen(function* () {
      const s = yield* scene('e-new', [quiet, live], { fresh: 2, working: 'Working' })

      s.expect(edge).toHaveAttribute('data-away', '')
      s.expect(Locator.attr('id', 'bottom')).toHaveText('2 new')
      s.expect(urgent).toBeAbsent()
      s.click(HtmlLocator.role('button', { name: '2 new: back to the newest message' })).emitted(ThreadEdgeEvents.Returned())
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
})
