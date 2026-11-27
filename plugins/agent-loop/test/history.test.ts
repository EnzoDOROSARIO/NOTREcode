import { assert, describe, it } from '@effect/vitest'
import type { Message, MessagePart } from '@maocode/threads/contracts'
import { type CompactionMarker, Conversation, partKinds } from '../src/history.ts'
import { toolNameOf } from '../src/tools.ts'

const self = 'agent:default'

const message = (seq: number, author: 'user' | 'self', parts: ReadonlyArray<MessagePart>): Message => ({
  id: `m${seq}`,
  thread: 't',
  seq,
  parts: [...parts],
  author: author === 'self' ? { id: self, kind: 'agent', installation: null } : { id: 'ana', kind: 'human', installation: null },
  onBehalfOf: null,
  correlationId: `c${seq}`,
  at: seq,
})

const step = (promptThrough: number): MessagePart => ({ _tag: 'Extension', kind: partKinds.step, data: { runId: 'r', step: 1, promptThrough } })
const text = (value: string): MessagePart => ({ _tag: 'Text', text: value })
const call = (callId: string): MessagePart => ({ _tag: 'ToolCall', callId, tool: 'fs.read', input: { path: 'a' } })
const result = (callId: string): MessagePart => ({ _tag: 'ToolResult', callId, output: { content: 'x' }, isError: false })

describe('history', () => {
  it('maps operation ids to model tool names', () => {
    assert.strictEqual(toolNameOf('fs.applyPatch'), 'fs_applyPatch')
    assert.strictEqual(toolNameOf('plugin/op.name'), 'plugin_op_name')
  })

  it('places a message posted during a step after that step, never between a tool call and its result', () => {
    const history = Conversation.of(
      [
        message(1, 'user', [text('go')]),
        message(2, 'self', [step(1), call('c1')]),
        message(3, 'user', [text('steer')]),
        message(4, 'self', [step(1), result('c1')]),
      ],
      self,
    )
    assert.deepStrictEqual(
      Conversation.toModelMessages(history).map(entry => entry.role),
      ['user', 'assistant', 'tool', 'user'],
    )
  })

  it('closes a tool call that never got a result, so the prompt stays valid', () => {
    const messages = Conversation.toModelMessages(
      Conversation.of([message(1, 'user', [text('go')]), message(2, 'self', [step(1), call('c1')]), message(3, 'user', [text('again')])], self),
    )
    assert.deepStrictEqual(
      messages.map(entry => entry.role),
      ['user', 'assistant', 'tool', 'user'],
    )
    const closed = messages[2]?.role === 'tool' ? messages[2].content[0] : undefined
    assert.deepInclude(closed, { id: 'c1', name: 'fs_read', isError: true })
  })

  it('applies the latest compaction marker: summary first, pruned results replaced', () => {
    const marker = (seq: number, data: Pick<CompactionMarker, 'summary' | 'throughSeq' | 'pruned'>): Message =>
      message(seq, 'self', [{ _tag: 'Extension', kind: partKinds.compaction, data: { tokensBefore: 0, tokensAfter: 0, ...data } }])
    const history = Conversation.of(
      [
        message(1, 'user', [text('old')]),
        message(2, 'self', [step(1), call('c1')]),
        message(3, 'self', [step(1), result('c1')]),
        message(4, 'user', [text('new')]),
        message(5, 'self', [step(4), call('c2')]),
        message(6, 'self', [step(4), result('c2')]),
        marker(7, { summary: null, throughSeq: null, pruned: ['c2'] }),
        marker(8, { summary: 'old stuff', throughSeq: 3, pruned: [] }),
      ],
      self,
    )
    const messages = Conversation.toModelMessages(history)
    assert.deepStrictEqual(messages[0], { role: 'user', content: 'Summary of the earlier conversation (older messages were compacted):\n\nold stuff\n\nnew' })
    const pruned = messages[2]?.role === 'tool' ? messages[2].content[0]?.result : undefined
    assert.deepStrictEqual(pruned, { pruned: 'Output removed to save context; call the tool again if you need it.' })
    assert.strictEqual(history.through, 8)
  })

  it('a marker that kept head and tail shows the first and last lines of a pruned result', () => {
    const text = 'line-one\nline-two\nmiddle-stuff-here\nline-end\nlast\n'
    const history = Conversation.of(
      [
        message(1, 'self', [step(0), call('c1')]),
        message(2, 'self', [step(0), { _tag: 'ToolResult', callId: 'c1', output: text, isError: false }]),
        message(5, 'self', [
          {
            _tag: 'Extension',
            kind: partKinds.compaction,
            data: { summary: null, throughSeq: null, pruned: ['c1'], kept: { headChars: 12, tailChars: 8 }, tokensBefore: 0, tokensAfter: 0 },
          },
        ]),
      ],
      self,
    )
    const messages = Conversation.toModelMessages(history)
    const result = messages[1]?.role === 'tool' ? messages[1].content[0]?.result : undefined
    assert.deepStrictEqual(result, {
      pruned: `${text.length - 9 - 5} characters removed from the middle to save context; call the tool again if you need them.`,
      head: 'line-one\n',
      tail: 'last\n',
    })
  })

  it('a summary names the skills loaded before it', () => {
    const history = Conversation.of(
      [
        message(1, 'user', [text('go')]),
        message(4, 'self', [
          {
            _tag: 'Extension',
            kind: partKinds.compaction,
            data: { summary: 'old', throughSeq: 3, pruned: [], skills: ['tdd', 'jj'], tokensBefore: 0, tokensAfter: 0 },
          },
        ]),
      ],
      self,
    )
    const messages = Conversation.toModelMessages(history)
    const content = messages[0]?.role === 'user' ? messages[0].content : ''
    assert.include(content, 'Skills loaded before this summary')
    assert.include(content, 'tdd, jj')
  })

  it('lists the skills whose tool calls succeeded, once, in first-load order', () => {
    const history = Conversation.of(
      [
        message(1, 'self', [step(0), { _tag: 'ToolCall', callId: 's1', tool: 'skills.get', input: { name: 'tdd' } }]),
        message(2, 'self', [step(0), { _tag: 'ToolResult', callId: 's1', output: { instructions: 'a' }, isError: false }]),
        message(3, 'self', [step(0), { _tag: 'ToolCall', callId: 's2', tool: 'skills.get', input: { name: 'tdd' } }]),
        message(4, 'self', [step(0), { _tag: 'ToolResult', callId: 's2', output: { instructions: 'a' }, isError: false }]),
        message(5, 'self', [step(0), { _tag: 'ToolCall', callId: 's3', tool: 'skills.get', input: { name: 'bad' } }]),
        message(6, 'self', [step(0), { _tag: 'ToolResult', callId: 's3', output: { error: 'no' }, isError: true }]),
        message(7, 'self', [step(0), call('c9')]),
        message(8, 'self', [step(0), result('c9')]),
      ],
      self,
    )
    assert.deepStrictEqual(Conversation.loadedSkills(history.entries), ['tdd'])
  })

  it('prunes only results of summarized turns: never one inside the live cached window', () => {
    const history = Conversation.of(
      [
        // Turn one is older than the kept turns, so its result is prunable.
        message(1, 'user', [text('old')]),
        message(2, 'self', [step(1), call('old-call')]),
        message(3, 'self', [step(1), result('old-call')]),
        // Turn two and three are the kept turns; the marker below must not reach their results.
        message(4, 'user', [text('kept one')]),
        message(5, 'self', [step(4), call('kept-call')]),
        message(6, 'self', [step(4), result('kept-call')]),
        message(7, 'user', [text('kept two')]),
        message(8, 'self', [step(7), call('live-call')]),
        message(9, 'self', [step(7), result('live-call')]),
        message(10, 'self', [
          {
            _tag: 'Extension',
            kind: partKinds.compaction,
            data: { summary: null, throughSeq: null, pruned: ['old-call', 'kept-call', 'live-call'], tokensBefore: 0, tokensAfter: 0 },
          },
        ]),
      ],
      self,
    )
    // The marker named every result; the live window keeps its own whole and only the oldest turn is pruned.
    assert.deepStrictEqual([...history.pruned.keys()], ['old-call'])
    assert.deepStrictEqual([...Conversation.windowResults(history.entries)], ['kept-call', 'live-call'])
    const results = Conversation.toModelMessages(history).flatMap(message => (message.role === 'tool' ? message.content : []))
    for (const id of ['kept-call', 'live-call'])
      assert.deepInclude(
        results.find(part => part.id === id),
        { result: { content: 'x' } },
      )
    assert.deepInclude(
      results.find(part => part.id === 'old-call'),
      { result: { pruned: 'Output removed to save context; call the tool again if you need it.' } },
    )
  })

  it('moves the compaction cut to an earlier turn when a kept message has a lower seq than a summarized one', () => {
    // The steer (seq 5) is ordered after the step's result (seq 6): cutting before it would summarize seq 6 but keep seq 5.
    const history = Conversation.of(
      [
        message(1, 'user', [text('old')]),
        message(2, 'self', [step(1), text('ok')]),
        message(3, 'user', [text('go')]),
        message(4, 'self', [step(3), call('c1')]),
        message(5, 'user', [text('steer')]),
        message(6, 'self', [step(3), result('c1')]),
      ],
      self,
    )
    const { head, tail } = Conversation.split(history.entries, 1)
    assert.deepStrictEqual(
      head.map(entry => entry.seq),
      [1, 2],
    )
    assert.deepStrictEqual(
      tail.map(entry => entry.seq),
      [3, 4, 6, 5],
    )
  })
})
