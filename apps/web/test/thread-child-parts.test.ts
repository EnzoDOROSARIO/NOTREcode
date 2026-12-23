import { assert, describe, it } from '@effect/vitest'
import { RunControlMessage, RunControlPart } from '@notrecode/runs/web/run-control-part'

/**
 * The thread panel's child parts (`plans/30-effect-ui.md` §6): the run control as plain
 * functions over their Models, with the same Commands, guards and keys their Foldkit Bundles had.
 */

describe('run control part', () => {
  const parked = RunControlPart.update(
    RunControlPart.init('run-1'),
    RunControlMessage.ReceivedRunEvent({
      event: {
        cursor: 1,
        runId: 'run-1',
        at: 1,
        event: { _tag: 'Lifecycle', state: 'waitingApproval', reason: null, pendingApproval: { key: 'approval-1', reason: 'fs.write' } },
      },
    }),
  ).model

  it('a lifecycle event records the state and the approval the run waits on', () => {
    assert.strictEqual(parked.state, 'waitingApproval')
    assert.strictEqual(parked.pendingApproval?.key, 'approval-1')
  })

  it('an answer is sent once: all three buttons wait while it is on its way', () => {
    const approved = RunControlPart.update(parked, RunControlMessage.Approve())
    assert.deepStrictEqual(
      approved.commands.map(command => [command.name, command._tag === 'Interrupt' ? null : command.args]),
      [['AnswerApproval', { runId: 'run-1', approval: 'approval-1', approve: true, request: null, remember: false, reason: '' }]],
    )
    // Reject, Allow once and Allow for this thread send nothing more while the first answer is on its way.
    assert.deepStrictEqual(RunControlPart.update(approved.model, RunControlMessage.Reject({ reason: '' })).commands, [])
    assert.deepStrictEqual(RunControlPart.update(approved.model, RunControlMessage.Approve()).commands, [])
    assert.deepStrictEqual(RunControlPart.update(approved.model, RunControlMessage.ApproveForThread()).commands, [])
    const remembered = RunControlPart.update(parked, RunControlMessage.ApproveForThread())
    assert.deepStrictEqual(
      remembered.commands.map(command => [command.name, command._tag === 'Interrupt' ? null : command.args]),
      [['AnswerApproval', { runId: 'run-1', approval: 'approval-1', approve: true, request: null, remember: true, reason: '' }]],
    )
    assert.deepStrictEqual(RunControlPart.update(remembered.model, RunControlMessage.Reject({ reason: '' })).commands, [])
    const answered = RunControlPart.update(approved.model, RunControlMessage.Answered({ approval: 'approval-1', state: 'running', decided: null })).model
    assert.deepInclude(answered, { state: 'running', pendingApproval: null, answering: false })
  })

  it('a reply that comes after the run asked again leaves the next approval on screen', () => {
    const event = (cursor: number, state: 'running' | 'waitingApproval' | 'completed', key: string | null) =>
      RunControlMessage.ReceivedRunEvent({
        event: {
          cursor,
          runId: 'run-1',
          at: cursor,
          event: { _tag: 'Lifecycle', state, reason: null, pendingApproval: key === null ? null : { key, reason: 'fs.write' } },
        },
      })
    const reply = RunControlMessage.Answered({ approval: 'approval-1', state: 'running', decided: null })
    const running = RunControlPart.update(RunControlPart.update(parked, RunControlMessage.Approve()).model, event(2, 'running', null)).model
    const next = RunControlPart.update(running, event(3, 'waitingApproval', 'approval-2')).model
    const late = RunControlPart.update(next, reply).model
    assert.deepInclude(late, { state: 'waitingApproval', answering: false })
    assert.strictEqual(late.pendingApproval?.key, 'approval-2')
    assert.lengthOf(RunControlPart.update(late, RunControlMessage.Approve()).commands, 1, 'the next approval can be answered')
    // The turn ended before the reply came: it does not run again on screen.
    assert.strictEqual(RunControlPart.update(RunControlPart.update(running, event(3, 'completed', null)).model, reply).model.state, 'completed')
  })

  it('watches the run under the panel prefix, the approval views while a wait is unread, and nothing without a run', () => {
    assert.deepStrictEqual(
      RunControlPart.subscriptions(parked, message => message, 'p1/').map(subscription => subscription.key),
      ['p1/runs:"run-1"', 'p1/approval-views:"approval-1"'],
    )
    assert.deepStrictEqual(
      RunControlPart.subscriptions({ ...parked, questionReadFor: 'approval-1' }, message => message, 'p1/').map(subscription => subscription.key),
      ['p1/runs:"run-1"'],
    )
    assert.deepStrictEqual(
      RunControlPart.subscriptions(RunControlPart.init(''), message => message),
      [],
    )
  })
})
