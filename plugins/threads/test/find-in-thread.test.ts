import { assert, describe, it } from '@effect/vitest'
import type { Message as ThreadMessage } from '../src/contracts.ts'
import { FindInThread } from '../src/ui/find-in-thread.ts'

/**
 * Find in thread's rules on their own: which messages and occurrences a query matches (the thread's own text always,
 * tool calls only with the toggle), where a search lands for a reader at the tail, and how a step wraps.
 */

const message = (seq: number, parts: ThreadMessage['parts']): ThreadMessage => ({
  id: `m${seq}`,
  thread: 't1',
  seq,
  parts,
  author: { id: 'alice', kind: 'human', installation: null },
  onBehalfOf: null,
  correlationId: `c${seq}`,
  at: seq,
})

const thread: ReadonlyArray<ThreadMessage> = [
  message(1, [{ _tag: 'Text', text: 'The watcher retries a failed read twice.' }]),
  message(2, [
    { _tag: 'Text', text: 'Two retries, then it gives up.' },
    { _tag: 'ToolCall', callId: 'c1', tool: 'fs.read', input: { path: 'retries.ts' } },
  ]),
  message(3, [{ _tag: 'ToolResult', callId: 'c1', output: { text: 'export const retries = 2' }, isError: false }]),
  message(4, [{ _tag: 'Text', text: 'Fixed the retry loop.' }]),
  message(5, [{ _tag: 'Text', text: 'Retry it, then retry again.' }]),
]

describe('find in thread', () => {
  it('finds every occurrence in a message’s own text, case-insensitively, oldest first', () => {
    const answer = FindInThread.matches({ messages: thread, query: 'Retry', kinds: ['user', 'agent'] })
    assert.deepStrictEqual(
      answer.matches.map(match => `${match.messageId}:${String(match.occurrence)}:${match.callId}`),
      ['m4:0:', 'm5:0:', 'm5:1:'],
    )
    assert.isFalse(answer.truncated)
  })

  it('a query typed further reads only the messages that held what was typed before', () => {
    const read: Array<number> = []
    const messages = thread.map(plain =>
      Object.defineProperty({ ...plain }, 'parts', {
        enumerable: true,
        get: () => {
          read.push(plain.seq)
          return plain.parts
        },
      }),
    )
    const kinds = ['user', 'agent', 'tools'] as const
    const search = (query: string, list: ReadonlyArray<ThreadMessage> = messages) => {
      read.length = 0
      const { matches } = FindInThread.matches({ messages: list, query, kinds })
      return { read: [...new Set(read)], matches }
    }
    assert.deepStrictEqual(search('retry').read, [1, 2, 3, 4, 5])
    const further = search('retry it')
    assert.deepStrictEqual(further.read, [4, 5], 'the other messages never said "retry"')
    assert.deepStrictEqual(further.matches, FindInThread.matches({ messages: [...thread], query: 'retry it', kinds }).matches)
    assert.deepStrictEqual(search('ret').read, [1, 2, 3, 4, 5], 'a shorter query starts over')
    assert.deepStrictEqual(search('retry', [...messages]).read, [1, 2, 3, 4, 5], 'so does a thread that moved')
  })

  it('a query typed further still reaches what the capped search did not read', () => {
    const many = [
      ...Array.from({ length: 501 }, (_, index) => message(index + 1, [{ _tag: 'Text', text: 'row' }])),
      message(502, [{ _tag: 'Text', text: 'rowan' }]),
    ]
    assert.isTrue(FindInThread.matches({ messages: many, query: 'row', kinds: ['user'] }).truncated)
    assert.deepStrictEqual(
      FindInThread.matches({ messages: many, query: 'rowa', kinds: ['user'] }).matches.map(match => match.seq),
      [502],
    )
  })

  it('leaves tool calls and their output out unless the toggle is on', () => {
    assert.deepStrictEqual(FindInThread.matches({ messages: thread, query: 'export', kinds: ['user', 'agent'] }).matches, [])
    const withTools = FindInThread.matches({ messages: thread, query: 'export', kinds: ['user', 'agent', 'tools'] })
    assert.deepStrictEqual(
      withTools.matches.map(match => `${match.messageId}:${match.callId}:${String(match.occurrence)}`),
      ['m3:c1:0'],
      'the result’s output, named by its call',
    )
  })

  it('searches only the scopes the segmented control names: people, the agent, or tool output', () => {
    const answer = {
      ...message(6, [{ _tag: 'Text', text: 'The agent retries once.' }]),
      author: { id: 'agent:default', kind: 'agent' as const, installation: null },
    }
    const messages = [...thread, answer]
    const userOnly = FindInThread.matches({ messages, query: 'The watcher', kinds: ['user'] })
    assert.deepStrictEqual(
      userOnly.matches.map(match => match.messageId),
      ['m1'],
    )
    assert.deepStrictEqual(
      FindInThread.matches({ messages, query: 'agent retries', kinds: ['agent'] }).matches.map(match => match.messageId),
      ['m6'],
    )
    assert.deepStrictEqual(FindInThread.matches({ messages, query: 'agent retries', kinds: ['user'] }).matches, [], 'the agent scope holds the answers')
    assert.deepStrictEqual(
      FindInThread.matches({ messages, query: 'export', kinds: ['tools'] }).matches.map(match => match.callId),
      ['c1'],
    )
    assert.deepStrictEqual(FindInThread.matches({ messages, query: 'export', kinds: ['user', 'agent'] }).matches, [])
  })

  it('matches nothing for a blank query', () => {
    assert.deepStrictEqual(FindInThread.matches({ messages: thread, query: '   ', kinds: ['user', 'agent', 'tools'] }), { matches: [], truncated: false })
  })

  it('lands a new search on the newest match at or above the reader, and Enter walks older', () => {
    const answer = FindInThread.matches({ messages: thread, query: 'e', kinds: ['user', 'agent'] })
    const count = answer.matches.length
    const at = FindInThread.initialIndex({ matches: answer.matches, readerSeq: 2 })
    assert.strictEqual(answer.matches[at]?.messageId, 'm2', 'the reader was at message 2: the newest match there or above')
    assert.strictEqual(FindInThread.step({ index: at, count, direction: 'older' }), at - 1, 'Enter steps older')
    assert.strictEqual(FindInThread.step({ index: at, count, direction: 'newer' }), at + 1, 'Shift+Enter steps newer')
    assert.strictEqual(FindInThread.step({ index: count - 1, count, direction: 'newer' }), 0, 'wraps at the newest')
    assert.strictEqual(FindInThread.step({ index: 0, count, direction: 'older' }), count - 1, 'wraps at the oldest')
    assert.strictEqual(FindInThread.initialIndex({ matches: [], readerSeq: 4 }), -1)
  })

  it('counts from the newest match, since the reader opens a thread at its tail', () => {
    assert.strictEqual(FindInThread.label({ index: 4, count: 5, truncated: false }), '1 of 5')
    assert.strictEqual(FindInThread.label({ index: 0, count: 5, truncated: false }), '5 of 5')
    assert.strictEqual(FindInThread.label({ index: 0, count: 0, truncated: false }), '0 of 0')
    assert.strictEqual(FindInThread.label({ index: 499, count: 500, truncated: true }), '1 of 500+')
  })
})
