import { assert, describe, it } from '@effect/vitest'
import type { Message as ThreadMessage, MessagesEvent } from '@maocode/threads/contracts'
import { Schema } from 'effect'
import { openThread, ThreadView, type ThreadViewModel } from '../src/web/views/thread-view.ts'

const threadViewInitial = (threadId: string, title: string) => openThread(ThreadView.init().model, threadId, title, undefined)

const message = (seq: number): ThreadMessage => ({
  id: `m${seq}`,
  thread: 't1',
  seq,
  parts: [{ _tag: 'Text', text: `#${seq}` }],
  author: { id: 'alice', kind: 'human', installation: null },
  onBehalfOf: null,
  correlationId: `c${seq}`,
  at: seq,
})

const send = (model: ThreadViewModel, message: typeof ThreadView.Message.Type) => ThreadView.update(model, message, undefined)

const received = (event: MessagesEvent) => Schema.decodeUnknownSync(ThreadView.Message)({ _tag: 'ReceivedMessages', event })

describe('thread view messages', () => {
  it('a resumed snapshot merges by id instead of replacing the messages already shown', () => {
    const model = { ...threadViewInitial('t1', 'Fix login'), messages: [message(1), message(2)] }
    // A watch that resumed at seq 2 snapshots only what came after it; the two messages already drawn must stay.
    const next = ThreadView.update(model, received({ _tag: 'Snapshot', thread: 't1', messages: [message(3)], cursor: 3 }), undefined)
    assert.deepStrictEqual(
      next.model.messages.map(item => item.seq),
      [1, 2, 3],
    )
  })

  it('a delta upserts by id and keeps seq order', () => {
    const model = { ...threadViewInitial('t1', 'Fix login'), messages: [message(1), message(3)] }
    const next = ThreadView.update(model, received({ _tag: 'Delta', message: message(2), cursor: 2 }), undefined)
    assert.deepStrictEqual(
      next.model.messages.map(item => item.seq),
      [1, 2, 3],
    )
  })

  it('a message sent while a turn runs steers it instead of starting another run', () => {
    const model = { ...threadViewInitial('t1', 'Fix login'), draft: 'Also check the tests', busy: true, runId: 'run-1' }
    const next = send(model, { _tag: 'Submitted' })
    assert.strictEqual(next.commands?.[0]?.name, 'SteerTurn')
    assert.deepStrictEqual(next.commands?.[0]?.args, { runId: 'run-1', text: 'Also check the tests', mode: 'next-step' })
    assert.strictEqual(next.model.busy, true)
  })

  it('the second action steers now, and does nothing while no turn runs', () => {
    const model = { ...threadViewInitial('t1', 'Fix login'), draft: 'Stop, use pnpm', busy: true, runId: 'run-1' }
    const next = send(model, { _tag: 'SubmittedNow' })
    assert.strictEqual(next.commands?.[0]?.name, 'SteerTurn')
    assert.deepStrictEqual(next.commands?.[0]?.args, { runId: 'run-1', text: 'Stop, use pnpm', mode: 'now' })
    const idle = send({ ...model, busy: false, runId: '' }, { _tag: 'SubmittedNow' })
    assert.deepStrictEqual(idle.commands ?? [], [])
  })

  it('a steered bubble shows queued → delivered → applied, and a late event never moves it back', () => {
    const model = { ...threadViewInitial('t1', 'Fix login'), messages: [message(1)], busy: true, runId: 'run-1' }
    const steered = send(model, { _tag: 'Steered', runId: 'run-1', delivered: 'next-step', messageId: 'm1', mode: 'now' }).model
    assert.deepStrictEqual(steered.steers, { m1: { state: 'queued', mode: 'now' } })
    const event = (state: 'queued' | 'delivered' | 'applied') =>
      Schema.decodeUnknownSync(ThreadView.Message)({
        _tag: 'ReceivedAgentEvent',
        event: { _tag: 'SteerDelivery', runId: 'run-1', threadId: 't1', step: 2, messageId: 'm1', messageSeq: 1, mode: 'now', state },
      })
    const delivered = ThreadView.update(steered, event('delivered'), undefined).model
    const applied = ThreadView.update(delivered, event('applied'), undefined).model
    assert.deepStrictEqual(applied.steers, { m1: { state: 'applied', mode: 'now' } })
    assert.deepStrictEqual(ThreadView.update(applied, event('queued'), undefined).model.steers, applied.steers)
  })

  it('the next run uses the model the picker set for the thread', () => {
    const model = {
      ...threadViewInitial('t1', 'Fix login'),
      draft: 'Say hi',
      agent: { id: 'reviewer', model: 'scripted/alt' },
    }
    const next = send(model, { _tag: 'Submitted' })
    assert.strictEqual(next.commands?.[0]?.name, 'SendMessage')
    assert.deepStrictEqual(next.commands?.[0]?.args, { threadId: 't1', text: 'Say hi', agentId: 'reviewer', model: 'scripted/alt' })
  })

  it('a first message creates the thread, tells the shell, then runs the turn', () => {
    const model = { ...threadViewInitial('', ''), draft: 'New topic' }
    const next = send(model, { _tag: 'Submitted' })
    assert.strictEqual(next.commands?.[0]?.name, 'CreateThread')
    assert.deepStrictEqual(next.commands?.[0]?.args, { text: 'New topic' })
  })
})
