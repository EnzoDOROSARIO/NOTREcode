import { assert, describe, it } from '@effect/vitest'
import type { Message as ThreadMessage, MessagesEvent } from '@maocode/threads/contracts'
import { Schema } from 'effect'
import { openThread, ThreadView } from '../src/web/views/thread-view.ts'

const threadViewInitial = (threadId: string, title: string) => openThread(ThreadView.init().model, threadId, title)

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
})
