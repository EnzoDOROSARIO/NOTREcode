// @vitest-environment happy-dom
import { Html } from '@effect/ui/html'
import { HtmlScene } from '@effect/ui/html/testing'
import { Locator } from '@effect/ui/testing'
import { assert, describe, it } from '@effect/vitest'
import { Effect } from 'effect'
import { ComposerBar } from '../src/ui/composer-bar.ts'
import { openThread, ThreadViewMessage, ThreadViewModel, ThreadViewPart } from '../src/ui/thread-view-part.ts'

/**
 * A run this page does not show ends while the turn it follows runs. The page went idle with that turn's id, and a later
 * `StepStarted` of the same run could not make it busy again (only a run id the page has not adopted does), so the Stop
 * was gone for the rest of the turn.
 *
 * Such a run can be the CLI session's own background work: `background-session-…` (kind
 * `agent.external.claude-code.background`) starts as a turn (`wakeInput` in `plugins/agent-runtimes/src/plugin.ts`) and
 * publishes `StepStarted` and its end with its own run id into the event log every page watches.
 *
 * Found by reading the code while looking for a Stop button a check with the real Claude Code did not find (2026-12-28).
 * It is not shown to be the cause of that: there the background run ended only when the turn itself did.
 */

const open = openThread(ThreadViewPart.init().model, 't1', 'Stop check', undefined)

const step = (model: ThreadViewModel, message: ThreadViewMessage) => ThreadViewPart.update(model, message)

const SeatHost = (model: ThreadViewModel) =>
  Html.component({ name: 'LateStopSeat', model: ThreadViewModel, message: ThreadViewMessage }).make({
    init: $ => $.set(model),
    update: ($, message) => $.set(ThreadViewPart.update($.model, message).model),
    view: (h, current) => h.div.children(...ComposerBar.send(h, current, message => message)),
  })

/** A step of a run, as the thread's event log delivers it. */
const stepOf = (runId: string, cursor: number, step = 1) =>
  ThreadViewMessage.ReceivedAgentEvent({ event: { _tag: 'StepStarted', threadId: 't1', runId, step }, cursor })

/** That run's end, as a turn of its own that stopped: what a wake turn of the CLI session publishes. */
const ended = (runId: string, cursor: number, how: 'Interrupted' | 'TurnFinished') =>
  ThreadViewMessage.ReceivedAgentEvent({
    event:
      how === 'Interrupted'
        ? { _tag: 'Interrupted', threadId: 't1', runId, step: 1, state: 'cancelled', by: { id: 'web-dev', as: 'person' }, reason: null }
        : { _tag: 'TurnFinished', threadId: 't1', runId, step: 1, stopReason: 'interrupted' },
    cursor,
  })

const backgroundRun = 'background-session-81fa374f668e2401:73373:25'

describe('a run that ends after the next turn began', () => {
  it.effect('keeps the next turn running, its Stop on the seat, when the run the session reported ends', () =>
    Effect.gen(function* () {
      // The turn the person stopped ends, the session's background run starts as a turn of its own, the next turn
      // begins, then that background turn ends while it runs.
      const stopped = step(
        { ...open, busy: true, runId: 'run-1', stopping: { runId: 'run-1', force: false, also: null } },
        ThreadViewMessage.Interrupted({ runId: 'run-1', state: 'cancelled' }),
      ).model
      assert.deepInclude(stopped, { busy: false, runId: 'run-1' })
      const reported = step(stopped, stepOf(backgroundRun, 41)).model
      assert.deepInclude(reported, { busy: true, runId: backgroundRun })
      const started = step(reported, stepOf('run-2', 42)).model
      assert.deepInclude(started, { busy: true, runId: 'run-2' })
      const late = step(started, ended(backgroundRun, 43, 'Interrupted')).model
      assert.deepInclude(late, { busy: true, runId: 'run-2', stopping: null })
      // The turn's own next step says nothing new: it is the run the page already holds.
      const again = step(late, stepOf('run-2', 44, 2)).model
      assert.deepInclude(again, { busy: true, runId: 'run-2' })
      const scene = yield* HtmlScene.make(SeatHost(late), {})
      assert.lengthOf(Locator.all(scene.root, Locator.attr('id', 'interrupt')), 1, 'the running turn keeps a Stop')
      scene.expect(Locator.attr('aria-label', 'Stop')).toExist()
    }).pipe(Effect.scoped),
  )

  it.effect('keeps it running when that run finishes its turn instead', () =>
    Effect.gen(function* () {
      const started = step(step({ ...open, busy: true, runId: 'run-1' }, stepOf(backgroundRun, 41)).model, stepOf('run-2', 42)).model
      const late = step(started, ended(backgroundRun, 43, 'TurnFinished')).model
      assert.deepInclude(late, { busy: true, runId: 'run-2' })
      const scene = yield* HtmlScene.make(SeatHost(late), {})
      scene.expect(Locator.attr('aria-label', 'Stop')).toExist()
    }).pipe(Effect.scoped),
  )

  it.effect('keeps it running when the answer to the page’s own Stop arrives after that turn began', () =>
    Effect.gen(function* () {
      const busy = { ...open, busy: true, runId: 'run-2' }
      const late = step(busy, ThreadViewMessage.Interrupted({ runId: 'run-1', state: 'cancelled' })).model
      assert.deepInclude(late, { busy: true, runId: 'run-2' })
      const scene = yield* HtmlScene.make(SeatHost(late), {})
      scene.expect(Locator.attr('aria-label', 'Stop')).toExist()
    }).pipe(Effect.scoped),
  )
})
