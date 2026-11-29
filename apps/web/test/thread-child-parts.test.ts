import { assert, describe, it } from '@effect/vitest'
import type { Review } from '@maocode/reviews/contracts'
import { ReviewCardPart } from '../src/web/shell/thread/review-card-part.ts'
import { RunControlMessage, RunControlPart } from '../src/web/shell/thread/run-control-part.ts'
import { WakeMenuMessage, WakeMenuPart } from '../src/web/shell/thread/wake-menu-part.ts'

/**
 * The thread panel's child parts (`plans/work/effect-ui-phase4.md` §6): the run control, the review card and the wake
 * menu as plain functions over their Models, with the same Commands, guards and keys their Foldkit Bundles had.
 */

const review: Review = {
  id: 'review-1',
  runId: 'run-1',
  threadId: 't1',
  agent: 'builder',
  mode: 'human',
  status: 'pending',
  round: 1,
  createdAt: 0,
  decidedAt: null,
  decidedBy: null,
  note: null,
  summary: 'Added the helper.',
  changes: { source: 'jj', truncated: false, files: [] },
  commands: [],
  comments: [],
  reviewer: null,
  agentVerdict: null,
  integration: null,
}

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

  it('an answer is sent once: both buttons wait while it is on its way', () => {
    const approved = RunControlPart.update(parked, RunControlMessage.Approve())
    assert.deepStrictEqual(
      approved.commands.map(command => [command.name, command._tag === 'Interrupt' ? null : command.args]),
      [['AnswerApproval', { runId: 'run-1', approval: 'approval-1', approve: true }]],
    )
    assert.deepStrictEqual(RunControlPart.update(approved.model, RunControlMessage.Reject()).commands, [])
    const answered = RunControlPart.update(approved.model, RunControlMessage.Answered({ state: 'running' })).model
    assert.deepInclude(answered, { state: 'running', pendingApproval: null, answering: false })
  })

  it('watches the run under the panel prefix, and nothing without a run', () => {
    assert.deepStrictEqual(
      RunControlPart.subscriptions(parked, message => message, 'p1/').map(subscription => subscription.key),
      ['p1/runs:"run-1"'],
    )
    assert.deepStrictEqual(
      RunControlPart.subscriptions(RunControlPart.init(''), message => message),
      [],
    )
  })
})

describe('review card part', () => {
  it('a decision carries the WebMCP correlation id and the changes text, and waits while busy', () => {
    const typed = ReviewCardPart.update({ ...ReviewCardPart.init('t1'), review }, { _tag: 'TypedChanges', text: 'Rename it' }).model
    const decided = ReviewCardPart.update(typed, { _tag: 'Decided', decision: 'changes', correlationId: 'webmcp:page.review.changes:1' })
    assert.strictEqual(decided.commands[0]?.name, 'DecideReview')
    assert.deepStrictEqual(decided.commands[0]?._tag === 'Interrupt' ? null : decided.commands[0]?.args, {
      reviewId: 'review-1',
      decision: 'changes',
      text: 'Rename it',
      correlationId: 'webmcp:page.review.changes:1',
    })
    assert.deepStrictEqual(ReviewCardPart.update(decided.model, { _tag: 'Decided', decision: 'accept' }).commands, [])
  })

  it('a line comment opens only on an open review, and a reload of the same review keeps it', () => {
    const opened = ReviewCardPart.update({ ...ReviewCardPart.init('t1'), review }, { _tag: 'OpenedLine', file: 'a.ts', line: 2, side: 'new' }).model
    assert.deepStrictEqual(opened.draft, { file: 'a.ts', line: 2, side: 'new', text: '' })
    assert.deepStrictEqual(ReviewCardPart.update(opened, { _tag: 'Loaded', review }).model.draft, opened.draft)
    assert.isNull(ReviewCardPart.update(opened, { _tag: 'Loaded', review: { ...review, id: 'review-2' } }).model.draft)
    const accepted = { ...ReviewCardPart.init('t1'), review: { ...review, status: 'accepted' as const } }
    assert.isNull(ReviewCardPart.update(accepted, { _tag: 'OpenedLine', file: 'a.ts', line: 2, side: 'new' }).model.draft)
  })

  it('a review card message reloads the newest review, and the card survives a new run on the same thread only', () => {
    assert.deepStrictEqual(
      ReviewCardPart.update(ReviewCardPart.init('t1'), { _tag: 'SawCard' }).commands.map(command => command.name),
      ['LoadReview'],
    )
    assert.deepStrictEqual(ReviewCardPart.update(ReviewCardPart.init(''), { _tag: 'SawCard' }).commands, [])
    const shown = { ...ReviewCardPart.init('t1'), review }
    assert.strictEqual(ReviewCardPart.forThread(shown, 't1'), shown)
    assert.isNull(ReviewCardPart.forThread(shown, 't2').review)
    assert.deepStrictEqual(
      ReviewCardPart.subscriptions(shown, message => message, 'p1/').map(subscription => subscription.key),
      ['p1/cards:"t1"'],
    )
  })
})

describe('wake menu part', () => {
  it('the header button toggles the menu and lists the thread’s wakes on open', () => {
    const opened = WakeMenuPart.update(WakeMenuPart.initial, WakeMenuMessage.Toggled({ threadId: 't1' }))
    assert.deepInclude(opened.model, { open: true, threadId: 't1', busy: true })
    assert.deepStrictEqual(
      opened.commands.map(command => command.name),
      ['ListWakes'],
    )
    const closed = WakeMenuPart.update(opened.model, WakeMenuMessage.Toggled({ threadId: 't1' }))
    assert.deepStrictEqual([closed.model.open, closed.commands], [false, []])
  })

  it('the palette only opens it, and a PR wake clears the PR field', () => {
    const opened = WakeMenuPart.update(WakeMenuPart.initial, WakeMenuPart.open('t1'))
    assert.deepStrictEqual(WakeMenuPart.update(opened.model, WakeMenuPart.open('t1')), { model: opened.model, commands: [] })
    const listed = WakeMenuPart.update({ ...opened.model, pr: '42' }, WakeMenuMessage.Listed({ wakes: [] })).model
    const chose = WakeMenuPart.update(listed, WakeMenuMessage.Chose({ choice: { on: 'pr', target: '42' } }))
    assert.deepStrictEqual(
      chose.commands.map(command => command.name),
      ['CreateWake'],
    )
    assert.strictEqual(chose.model.pr, '')
  })
})
