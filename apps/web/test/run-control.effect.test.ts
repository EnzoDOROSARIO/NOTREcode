// @vitest-environment happy-dom
import { HtmlScene } from '@effect/ui/html/testing'
import { Locator } from '@effect/ui/testing'
import { describe, it } from '@effect/vitest'
import { assert } from '@effect/vitest'
import { Effect } from 'effect'
import { RunControlMessage as PartMessage, RunControlPart } from '../src/web/shell/thread/run-control-part.ts'
import { ThreadPanelMessage, ThreadPanelPart } from '../src/web/shell/thread/thread-panel-part.ts'
import { RunControl, RunControlEvents, RunControlMessage } from '../src/web/views/run-control-component.ts'
import { type RunControlFacts, runControlChannels } from '../src/web/views/run-control-facts.ts'

/**
 * The run control's card as an Effect UI component (`plans/30-effect-ui.md`, 3b.4): the approval the thread
 * panel publishes on the tab's channel, drawn, and the answer chosen reported back. Each case uses a panel of its own.
 */

const parked: RunControlFacts = {
  scope: '',
  state: 'waitingApproval',
  reason: '',
  pendingApproval: { key: 'approval-1', reason: 'fs.write is not in the allow list' },
  decided: null,
  call: { tool: 'fs.write', summary: 'notes.txt' },
  answering: false,
  error: '',
  mayDecide: true,
}

const opened = (panel: string, facts: RunControlFacts) =>
  Effect.gen(function* () {
    runControlChannels.of(panel).publish(facts)
    return yield* HtmlScene.make(RunControl, { panel })
  })

describe('the run control card draws the run the thread panel publishes', () => {
  it.effect('a parked call names the tool, its arguments and why it waits, and each button reports its answer', () =>
    Effect.gen(function* () {
      const s = yield* opened('rc-parked', parked)
      s.expect(Locator.attr('id', 'approval')).toHaveAttribute('role', 'group')
      s.expect(Locator.attr('id', 'approval-title')).toHaveText('Allow fs.write?')
      s.expect(Locator.attr('id', 'approval-args')).toHaveText('notes.txt')
      s.expect(Locator.attr('id', 'approval-reason')).toHaveText('fs.write is not in the allow list')
      s.click(Locator.attr('id', 'approve')).emitted(RunControlEvents.Approve())
      s.click(Locator.attr('id', 'reject')).emitted(RunControlEvents.Reject())
    }),
  )

  it.effect('an answer on its way keeps both buttons waiting, and a failed run leaves its reason under another tab’s ids', () =>
    Effect.gen(function* () {
      const s = yield* opened('rc-other', { ...parked, scope: 'rc-other', answering: true })
      s.expect(Locator.attr('id', 'approve--rc-other')).toHaveAttribute('aria-busy', 'true')
      s.expect(Locator.attr('id', 'approve')).toBeAbsent()
      s.subscription(
        'facts',
        RunControlMessage.Received({ facts: { ...parked, scope: 'rc-other', state: 'failed', reason: 'The model refused.', pendingApproval: null } }),
      )
      s.expect(Locator.attr('id', 'approval--rc-other')).toBeAbsent()
      s.expect(Locator.attr('id', 'run-reason--rc-other')).toHaveText('The model refused.')
    }),
  )

  it.effect('a failed run offers Retry next to its reason, and Retry reports itself (dogfood 2026-12-04 #5)', () =>
    Effect.gen(function* () {
      const s = yield* opened('rc-failed', { ...parked, state: 'failed', reason: 'ModelError: the output did not match', pendingApproval: null })
      s.expect(Locator.attr('id', 'run-reason')).toHaveText('ModelError: the output did not match')
      s.expect(Locator.attr('id', 'retry')).toHaveText('Retry')
      s.click(Locator.attr('id', 'retry')).emitted(RunControlEvents.Retry())
    }),
  )

  it.effect('a run that did not fail offers no Retry', () =>
    Effect.gen(function* () {
      const s = yield* opened('rc-done', { ...parked, state: 'completed', pendingApproval: null })
      s.expect(Locator.attr('id', 'retry')).toBeAbsent()
    }),
  )
})

describe('Retry runs the failed turn again through runs.retry', () => {
  const failedRun = { ...RunControlPart.init('run-1'), state: 'failed', reason: 'ModelError: boom' }

  it('Retry on a failed run asks once and waits; a run that did not fail asks nothing', () => {
    const asked = RunControlPart.update(failedRun, PartMessage.Retry())
    assert.strictEqual(asked.commands.length, 1)
    assert.isTrue(asked.model.answering)
    assert.strictEqual(RunControlPart.update(asked.model, PartMessage.Retry()).commands.length, 0)
    assert.strictEqual(RunControlPart.update({ ...failedRun, state: 'running' }, PartMessage.Retry()).commands.length, 0)
  })

  it('an accepted retry clears the failure and the thread works again under the same run', () => {
    const panel = ThreadPanelPart.init().model
    const failed = { ...panel, runControl: { ...failedRun, answering: true }, threadView: { ...panel.threadView, threadId: 't1', runId: 'run-1' } }
    const retried = ThreadPanelPart.update(
      failed,
      ThreadPanelMessage.GotRunControlMessage({ message: PartMessage.Retried({ runId: 'run-1', state: 'running' }) }),
    ).model
    assert.strictEqual(retried.runControl.state, 'running')
    assert.strictEqual(retried.runControl.reason, '')
    assert.isFalse(retried.runControl.answering)
    assert.isTrue(retried.threadView.busy)
    assert.strictEqual(retried.threadView.runId, 'run-1')
  })
})

describe('one working signal while a call waits for approval (dogfood 2026-12-04 #6)', () => {
  it('an approval answered turns the parked call back into a running one, so the Working signals return while it runs', () => {
    const panel = ThreadPanelPart.init().model
    const parkedPanel = {
      ...panel,
      runControl: { ...RunControlPart.init('run-1'), state: 'waitingApproval' },
      threadView: { ...panel.threadView, threadId: 't1', runId: 'run-1', busy: true, toolStatus: { c1: 'approval' as const } },
    }
    const lifecycle = (state: 'running' | 'waitingApproval') =>
      ThreadPanelMessage.GotRunControlMessage({
        message: PartMessage.ReceivedRunEvent({
          event: { cursor: 1, runId: 'run-1', at: 1, event: { _tag: 'Lifecycle', state, reason: null, pendingApproval: null } },
        }),
      })
    assert.deepStrictEqual(ThreadPanelPart.update(parkedPanel, lifecycle('running')).model.threadView.toolStatus, { c1: 'running' })
    const fresh = { ...parkedPanel, runControl: { ...parkedPanel.runControl, state: 'running' } }
    assert.deepStrictEqual(ThreadPanelPart.update(fresh, lifecycle('running')).model.threadView.toolStatus, { c1: 'approval' }, 'only the answer moves it')
  })
})

describe('a lost approval race names the answer that won (M3 D6)', () => {
  it('Answered carries the winner, and the next lifecycle event clears the line', () => {
    const model = { ...RunControlPart.init('run-1'), state: 'waitingApproval', answering: true }
    const lost = RunControlPart.update(model, PartMessage.Answered({ state: 'completed', decided: { kind: 'approve', name: 'Alice' } }))
    assert.deepInclude(lost.model, { decided: { kind: 'approve', name: 'Alice' }, pendingApproval: null, answering: false })
    const next = RunControlPart.update(
      lost.model,
      PartMessage.ReceivedRunEvent({
        event: { cursor: 2, runId: 'run-1', at: 2, event: { _tag: 'Lifecycle', state: 'running', reason: null, pendingApproval: null } },
      }),
    )
    assert.strictEqual(next.model.decided, null, 'the line lives until the run says something new')
  })

  it.effect('the card shows Already approved by Alice as a status line, with no answer buttons', () =>
    Effect.gen(function* () {
      const s = yield* opened('rc-lost', {
        ...parked,
        state: 'completed',
        pendingApproval: null,
        decided: { kind: 'approve', name: 'Alice' },
      })
      s.expect(Locator.attr('id', 'run-decided')).toHaveAttribute('role', 'status')
      s.expect(Locator.attr('id', 'run-decided')).toHaveText('Already approved by Alice')
      s.expect(Locator.attr('id', 'approve')).toBeAbsent()
      s.expect(Locator.attr('id', 'reject')).toBeAbsent()
    }),
  )

  it.effect('a rejected winner reads Already rejected by its name', () =>
    Effect.gen(function* () {
      const s = yield* opened('rc-lost-reject', { ...parked, state: 'failed', pendingApproval: null, decided: { kind: 'reject', name: 'Bea' } })
      s.expect(Locator.attr('id', 'run-decided')).toHaveText('Already rejected by Bea')
    }),
  )
})
