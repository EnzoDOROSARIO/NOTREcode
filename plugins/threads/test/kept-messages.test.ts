import { assert, describe, it } from '@effect/vitest'
import type { Message as ThreadMessage } from '@notrecode/threads/contracts'
import { keepRest, noneKept, takeKept } from '../src/ui/kept-messages.ts'

/** What a tab keeps of the messages it let go: the run next to the window on each side, within a limit in characters. */

const message = (seq: number, text = ''): ThreadMessage => ({
  id: `m${seq}`,
  thread: 't1',
  seq,
  parts: [{ _tag: 'Text', text }],
  author: { id: 'alice', kind: 'human', installation: null },
  onBehalfOf: null,
  correlationId: `c${seq}`,
  at: seq,
})
const range = (from: number, to: number, text = '') => Array.from({ length: to - from + 1 }, (_, index) => message(from + index, text))
const seqs = (messages: ReadonlyArray<ThreadMessage> | undefined) => messages?.map(item => item.seq)

describe('the messages a tab let go', () => {
  it('come back in the order they stood, page by page, then the server is asked where they end', () => {
    const kept = keepRest(noneKept, { messages: range(1, 10), earlier: 1, later: null }, range(1, 5))
    const first = takeKept(kept, 'later', 5, 3)
    assert.deepStrictEqual([seqs(first?.messages), first?.next], [[6, 7, 8], 8])
    const second = takeKept(first?.kept ?? noneKept, 'later', 8, 3)
    assert.deepStrictEqual([seqs(second?.messages), second?.next, second?.kept], [[9, 10], null, noneKept])

    const above = keepRest(noneKept, { messages: range(11, 20), earlier: 11, later: null }, range(16, 20))
    const up = takeKept(above, 'earlier', 16, 3)
    assert.deepStrictEqual([seqs(up?.messages), up?.next], [[13, 14, 15], 13])
    const top = takeKept(up?.kept ?? noneKept, 'earlier', 13, 3)
    assert.deepStrictEqual([seqs(top?.messages), top?.next], [[11, 12], 11], 'the page before message 11 is on the server')
  })

  it('grow by what is let go next, and are not used for another place in the thread', () => {
    const once = keepRest(noneKept, { messages: range(1, 10), earlier: null, later: null }, range(1, 8))
    const twice = keepRest(once, { messages: range(1, 8), earlier: null, later: 8 }, range(1, 5))
    assert.deepStrictEqual(seqs(twice.later?.messages), [6, 7, 8, 9, 10])
    assert.isUndefined(takeKept(twice, 'later', 4, 3), 'the window ends at another message')
    assert.isUndefined(takeKept(twice, 'later', null, 3), 'the thread ends there')
    const elsewhere = keepRest(twice, { messages: range(101, 110), earlier: 101, later: 110 }, range(101, 105))
    assert.deepStrictEqual(seqs(elsewhere.later?.messages), [106, 107, 108, 109, 110])
    assert.strictEqual(elsewhere.later?.beyond, 110)
  })

  it('stay under a limit in characters: the ones farthest from the reader go, and are read from the server again', () => {
    const size = JSON.stringify(message(100, 'x'.repeat(1000))).length
    const window = { messages: range(100, 130, 'x'.repeat(1000)), earlier: 100, later: 130 }
    const kept = keepRest(noneKept, window, window.messages.slice(10, 20), size * 6)
    assert.deepStrictEqual(seqs(kept.earlier?.messages), [107, 108, 109])
    assert.strictEqual(kept.earlier?.beyond, 107)
    assert.deepStrictEqual(seqs(kept.later?.messages), [120, 121, 122])
    assert.strictEqual(kept.later?.beyond, 122)
  })

  it('hold nothing when the message next to the reader alone is over the limit', () => {
    const huge = keepRest(noneKept, { messages: range(1, 3, 'x'.repeat(1000)), earlier: null, later: null }, range(1, 2, 'x'.repeat(1000)), 500)
    assert.deepStrictEqual(huge, noneKept)
  })
})
