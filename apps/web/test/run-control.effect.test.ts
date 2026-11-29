// @vitest-environment happy-dom
import { HtmlScene } from '@effect/ui/html/testing'
import { Locator } from '@effect/ui/testing'
import { describe, it } from '@effect/vitest'
import { Effect } from 'effect'
import { RunControl, RunControlEvents, RunControlMessage } from '../src/web/views/run-control-component.ts'
import { type RunControlFacts, runControlChannels } from '../src/web/views/run-control-facts.ts'

/**
 * The run control's card as an Effect UI component (`plans/work/effect-ui-phase4.md`, 3b.4): the approval the thread
 * panel publishes on the tab's channel, drawn, and the answer chosen reported back. Each case uses a panel of its own.
 */

const parked: RunControlFacts = {
  scope: '',
  state: 'waitingApproval',
  reason: '',
  pendingApproval: { key: 'approval-1', reason: 'fs.write is not in the allow list' },
  call: { tool: 'fs.write', summary: 'notes.txt' },
  answering: false,
  error: '',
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
})
