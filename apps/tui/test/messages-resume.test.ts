import { assert, describe, it } from '@effect/vitest'
import type { Message, MessagePart } from '@notrecode/threads/contracts'
import { step } from '../src/app/loop.ts'
import { type Model, TuiModel } from '../src/app/model.ts'

/**
 * `messages.watch` declares `onGenerationChange: 'restart'` and resumes from the last seq it delivered, so the snapshot
 * a plugin generation swap produces is empty (or carries only what arrived meanwhile). Replacing the transcript with it
 * emptied the open thread on every live switch — a profile, a setting — while the messages were still in the store.
 */

const human = { id: 'local', kind: 'human' as const, installation: null }

const message = (seq: number, text: string): Message => ({
  id: `m${seq}`,
  thread: 't1',
  seq,
  parts: [{ _tag: 'Text', text } satisfies MessagePart],
  author: human,
  onBehalfOf: null,
  correlationId: 'c',
  at: seq,
})

const model = (messages: ReadonlyArray<Message>): Model => ({
  ...TuiModel.initial({ width: 100, height: 30, channel: 'local' }),
  connection: 'ready',
  me: 'local',
  selected: 't1',
  messages,
})

const snapshot = (messages: ReadonlyArray<Message>, cursor: number): Parameters<typeof step>[1] => ({
  _tag: 'Messages',
  thread: 't1',
  event: { _tag: 'Snapshot', thread: 't1', messages, cursor },
})

describe('a messages snapshot after a generation change', () => {
  it('merges into what the transcript already shows instead of replacing it', () => {
    const first = message(1, 'hello')
    const resumed = step(model([first]), snapshot([], 1), [])
    assert.deepStrictEqual(
      resumed.model.messages.map(each => each.seq),
      [1],
      'a resume that carries nothing keeps the transcript',
    )

    const second = message(2, 'Ready.')
    const merged = step(resumed.model, snapshot([second], 2), [])
    assert.deepStrictEqual(
      merged.model.messages.map(each => each.seq),
      [1, 2],
      'what the new generation delivered joins it, in seq order',
    )

    const again = step(merged.model, snapshot([second], 2), [])
    assert.deepStrictEqual(
      again.model.messages.map(each => each.seq),
      [1, 2],
      'the same message twice is one row',
    )
  })

  it('merges a long snapshot in one pass: seq is read O(n log n) times, not once per message per message', () => {
    const count = 2_000
    let reads = 0
    // Plain messages with a counting getter: the update must not copy and re-sort the transcript per arrived message.
    const counted = Array.from({ length: count }, (_, index) => {
      const plain = message(count - index, 'x')
      return Object.defineProperty({ ...plain }, 'seq', {
        enumerable: true,
        get: () => {
          reads++
          return plain.seq
        },
      })
    })
    const merged = step(model([]), snapshot(counted, count), [])
    assert.strictEqual(merged.model.messages.length, count)
    assert.strictEqual(merged.model.messages[0]?.id, 'm1')
    assert.isBelow(reads, 40 * count * Math.log2(count))
  })
})
