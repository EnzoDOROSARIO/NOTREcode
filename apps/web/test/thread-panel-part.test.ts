import { assert, describe, it } from '@effect/vitest'
import { Schema } from 'effect'
import { RunControlMessage, RunControlPart } from '../src/web/shell/thread/run-control-part.ts'
import { showThread, ThreadPanelMessage, type ThreadPanelModel, ThreadPanelOut, ThreadPanelPart } from '../src/web/shell/thread/thread-panel-part.ts'
import { ThreadViewMessage } from '../src/web/shell/thread/thread-view-part.ts'
import { WakeMenuMessage } from '../src/web/shell/thread/wake-menu-part.ts'

/**
 * The thread panel as a part of the Effect UI shell (`plans/work/effect-ui-phase4.md` §6): the cross-talk the Foldkit
 * panel did between its children, the outbox the shell reads for one update, and two panels kept apart.
 */

const toView = (message: ThreadViewMessage) => ThreadPanelMessage.GotThreadViewMessage({ message })

const onThread = (threadId: string, title: string): ThreadPanelModel =>
  showThread(ThreadPanelPart.init().model, { threadId, title, choice: undefined, runId: '' })

const parkedRun = (model: ThreadPanelModel): ThreadPanelModel => ({
  ...model,
  runControl: { ...RunControlPart.init('run-1'), state: 'failed', reason: 'The model refused.' },
})

describe('thread panel part', () => {
  it('opens with the thread view’s read of who this page is, wrapped for the panel', () => {
    const opened = ThreadPanelPart.init()
    assert.deepStrictEqual(
      opened.commands.map(command => command.name),
      ['LoadContext'],
    )
    assert.isNull(opened.model.outbox)
  })

  it('a started turn resets the run control to that run and keeps the review of the same thread', () => {
    const model = { ...parkedRun(onThread('t1', 'Fix login')), reviewCard: { ...onThread('t1', 'x').reviewCard, changes: 'kept' } }
    const next = ThreadPanelPart.update(model, toView(ThreadViewMessage.StartedRun({ runId: 'run-2' })))
    assert.deepStrictEqual(next.model.runControl, RunControlPart.init('run-2'))
    assert.strictEqual(next.model.reviewCard.changes, 'kept')
    assert.isNull(next.model.outbox, 'a started turn asks the shell for nothing')
  })

  it('a turn a header child started is the one the header follows', () => {
    const next = ThreadPanelPart.update(parkedRun(onThread('t1', 'Fix login')), ThreadPanelMessage.HeaderAsked({ ask: { _tag: 'FollowRun', runId: 'run-3' } }))
    assert.deepStrictEqual(next.model.runControl, RunControlPart.init('run-3'))
  })

  it('opening another thread resets the run, the review and the wake menu, and follows a handoff’s run', () => {
    const model = ThreadPanelPart.update(
      { ...parkedRun(onThread('t1', 'Fix login')), reviewCard: { ...onThread('t1', 'x').reviewCard, changes: 'old' } },
      ThreadPanelMessage.GotWakeMenuMessage({ message: WakeMenuMessage.Toggled({ threadId: 't1' }) }),
    ).model
    assert.isTrue(model.wakeMenu.open)
    const other = showThread(model, { threadId: 't2', title: 'Other', choice: { id: 'reviewer', model: 'scripted/alt' }, runId: 'run-9' })
    assert.deepStrictEqual(other.runControl, RunControlPart.init('run-9'))
    assert.deepInclude(other.reviewCard, { threadId: 't2', review: null, changes: '' })
    assert.isFalse(other.wakeMenu.open)
    assert.deepInclude(other.threadView, { threadId: 't2', title: 'Other', agent: { id: 'reviewer', model: 'scripted/alt' } })
  })

  it('Created, Open, OpenDraft and PaletteAsked each reach the outbox once, and the next update clears it', () => {
    const fresh = { ...ThreadPanelPart.init().model, threadView: { ...ThreadPanelPart.init().model.threadView, draft: 'New topic' } }
    const asks: ReadonlyArray<readonly [ThreadPanelModel, ThreadPanelMessage, ThreadPanelModel['outbox']]> = [
      [
        fresh,
        toView(ThreadViewMessage.CreatedThread({ threadId: 't9', title: 'New topic', text: 'New topic', correlationId: '' })),
        { _tag: 'Created', threadId: 't9', title: 'New topic' },
      ],
      [
        onThread('t1', 'Fix login'),
        ThreadPanelMessage.HeaderAsked({ ask: { _tag: 'OpenThread', threadId: 't3', title: 'Branch', runId: null } }),
        { _tag: 'Open', threadId: 't3', title: 'Branch', runId: '' },
      ],
      [
        onThread('t1', 'Fix login'),
        toView(ThreadViewMessage.DraftShared({ draftId: 'd1', title: 'Shared' })),
        { _tag: 'OpenDraft', draftId: 'd1', title: 'Shared' },
      ],
      [onThread('t1', 'Fix login'), toView(ThreadViewMessage.SlashAsked()), { _tag: 'PaletteAsked' }],
    ]
    for (const [model, message, outbox] of asks) {
      const asked = ThreadPanelPart.update(model, message)
      assert.deepStrictEqual(asked.model.outbox, outbox)
      assert.isTrue(Schema.is(ThreadPanelOut)(asked.model.outbox), 'the shell decodes what it reads')
      assert.isNull(ThreadPanelPart.update(asked.model, toView(ThreadViewMessage.UpdatedDraft({ value: 'x' }))).model.outbox, `${outbox?._tag} is read once`)
    }
  })

  it('a child’s Commands come back wrapped in the panel’s messages', () => {
    const model = { ...onThread('t1', 'Fix login'), runControl: { ...RunControlPart.init('run-1'), pendingApproval: { key: 'a1', reason: 'fs.write' } } }
    const approved = ThreadPanelPart.update(model, ThreadPanelMessage.GotRunControlMessage({ message: RunControlMessage.Approve() }))
    assert.deepStrictEqual(
      approved.commands.map(command => command.name),
      ['AnswerApproval'],
    )
    assert.isTrue(approved.model.runControl.answering)
  })
})

describe('two thread panels', () => {
  it('keep their own archive holds, and opening another thread closes them', () => {
    const left = onThread('t1', 'Fix login')
    assert.deepStrictEqual(left.holds, { open: false })
    const opened = ThreadPanelPart.update(left, ThreadPanelMessage.GotHoldsMessage({ message: { _tag: 'Opened' } })).model
    assert.deepStrictEqual(opened.holds, { open: true })
    assert.deepStrictEqual(onThread('t1', 'Fix login').holds, { open: false }, 'the other panel stays closed')
    assert.deepStrictEqual(ThreadPanelPart.update(opened, ThreadPanelMessage.GotHoldsMessage({ message: { _tag: 'Closed' } })).model.holds, { open: false })
    assert.deepStrictEqual(showThread(opened, { threadId: 't2', title: 'Other', choice: undefined, runId: '' }).holds, { open: false })
  })

  it('keep their own draft, wake menu and run, and their subscriptions never share a key', () => {
    const left = onThread('t1', 'Fix login')
    const right = onThread('t1', 'Fix login')
    const typed = ThreadPanelPart.update(left, toView(ThreadViewMessage.UpdatedDraft({ value: 'only here' }))).model
    const opened = ThreadPanelPart.update(typed, ThreadPanelMessage.GotWakeMenuMessage({ message: WakeMenuMessage.Toggled({ threadId: 't1' }) })).model
    const followed = ThreadPanelPart.update(opened, ThreadPanelMessage.HeaderAsked({ ask: { _tag: 'FollowRun', runId: 'run-1' } })).model
    assert.deepInclude(followed.threadView, { draft: 'only here' })
    assert.isTrue(followed.wakeMenu.open)
    assert.strictEqual(followed.runControl.runId, 'run-1')
    assert.deepStrictEqual([right.threadView.draft, right.wakeMenu.open, right.runControl.runId], ['', false, ''])
    const keys = [
      ...ThreadPanelPart.subscriptions(followed, message => message, 'p1/'),
      ...ThreadPanelPart.subscriptions({ ...right, runControl: RunControlPart.init('run-1') }, message => message, 'p2/'),
    ].map(subscription => subscription.key)
    assert.strictEqual(new Set(keys).size, keys.length, keys.join(' '))
    assert.includeMembers(keys, ['p1/runs:"run-1"', 'p2/runs:"run-1"', 'p1/messages:"t1",1,false', 'p2/messages:"t1",1,false'])
  })
})
