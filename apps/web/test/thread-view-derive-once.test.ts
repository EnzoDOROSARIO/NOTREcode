import { assert, it } from '@effect/vitest'
import type { Message } from '@notrecode/threads/contracts'
import { openThread, pendingCall, Recording, ThreadViewPart } from '@notrecode/threads/web/thread-view-part'

it('derives timeline rows once for each updated model', () => {
  let iterations = 0
  const messages: Array<Message> = Array.from({ length: 500 }, (_, seq) => ({
    id: `m${seq}`,
    thread: 't1',
    seq,
    parts: [{ _tag: 'Text', text: `#${seq}` }],
    author: { id: 'alice', kind: 'human', installation: null },
    onBehalfOf: null,
    correlationId: `c${seq}`,
    at: seq,
  }))
  Object.defineProperty(messages, Symbol.iterator, {
    value: function* () {
      iterations++
      yield* Array.prototype.values.call(messages)
    },
  })
  const initial = openThread(ThreadViewPart.init().model, 't1', 'Thread', undefined)
  const model = {
    ...initial,
    messages,
    busy: true,
    live: { runId: 'r1', step: 1, text: '', reasoning: '', calls: [{ callId: 'c1', operationId: 'test', input: {} }] },
  }
  Recording.timeline(model)
  ThreadViewPart.update(model, { _tag: 'ShowedEarlier' })
  assert.strictEqual(iterations, 2)
  const delta = ThreadViewPart.update(model, {
    _tag: 'ReceivedAgentEvent',
    event: { _tag: 'TextDelta', runId: 'r1', threadId: 't1', step: 1, delta: 'hello' },
  }).model
  iterations = 0
  Recording.timeline(delta)
  ThreadViewPart.update(delta, { _tag: 'ShowedEarlier' })
  // A streamed word reads no posted message again.
  assert.strictEqual(iterations, 0)
  const approval = ThreadViewPart.update(delta, {
    _tag: 'ReceivedAgentEvent',
    event: { _tag: 'ApprovalNeeded', runId: 'r1', threadId: 't1', step: 1, callId: 'c1', reason: 'Review' },
  }).model
  iterations = 0
  Recording.timeline(approval)
  assert.isNotNull(pendingCall(approval))
  assert.strictEqual(iterations, 2)
})

it('hands the timeline the same windowed rows when a draw changed none of them', () => {
  const messages: Array<Message> = Array.from({ length: 500 }, (_, seq) => ({
    id: `m${seq}`,
    thread: 't1',
    seq,
    parts: [{ _tag: 'Text', text: `#${seq}` }],
    author: { id: 'alice', kind: 'human', installation: null },
    onBehalfOf: null,
    correlationId: `c${seq}`,
    at: seq,
  }))
  const model = { ...openThread(ThreadViewPart.init().model, 't1', 'Thread', undefined), messages }
  const first = Recording.timeline(model)
  // A keystroke in the composer draws the thread view again with the same rows: the timeline's channel must see the
  // same `items`, or it publishes and the whole timeline redraws for every key.
  assert.isTrue(first.earlier)
  assert.strictEqual(Recording.timeline({ ...model }).items, first.items)
  const earlier = Recording.timeline({ ...model, shown: model.shown + 40 })
  assert.notStrictEqual(earlier.items, first.items)
  assert.isAbove(earlier.items.length, first.items.length)
})
