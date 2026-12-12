import { assert, describe, it } from '@effect/vitest'
import { type Message, type MessagePart, ModelChanges } from '@notrecode/threads/contracts'

const agent = { id: 'agent:default', kind: 'agent' as const, installation: null }

const message = (seq: number, parts: ReadonlyArray<MessagePart>): Message => ({
  id: `m${seq}`,
  thread: 't1',
  seq,
  parts,
  author: agent,
  onBehalfOf: null,
  correlationId: `c${seq}`,
  at: seq,
})

const fast = { model: 'scripted/fast', provider: 'scripted', effort: 'high' }

describe('the model a loaded window of a thread names', () => {
  it('is the last step’s stamped model when the change that set it is older than the window', () => {
    // The newest page of a long thread: the change was recorded hundreds of messages earlier.
    const window = [
      message(900, [
        { _tag: 'Extension', kind: 'agent.step', data: { runId: 'r9', step: 1, promptThrough: 899, model: fast } },
        { _tag: 'Text', text: 'ok' },
      ]),
      message(901, [{ _tag: 'Text', text: 'thanks' }]),
    ]
    assert.deepStrictEqual(ModelChanges.currentOf(window), fast)
  })

  it('prefers a later change over an earlier stamp, and is null when nothing names a model', () => {
    const later = { model: 'scripted/default', provider: 'scripted', effort: null }
    const window = [
      message(1, [{ _tag: 'Extension', kind: 'agent.step', data: { runId: 'r1', step: 1, promptThrough: 0, model: fast } }]),
      message(2, [{ _tag: 'Extension', kind: 'agent.model', data: { from: fast, to: later, reason: 'selected', by: 'local', detail: null, runId: 'r2' } }]),
    ]
    assert.deepStrictEqual(ModelChanges.currentOf(window), later)
    assert.isNull(ModelChanges.currentOf([message(3, [{ _tag: 'Text', text: 'hi' }])]))
  })
})
