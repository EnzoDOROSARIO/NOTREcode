import type { Command } from '@effect/ui'
import { assert, beforeAll, describe, it } from '@effect/vitest'
import type { Message, MessagePart } from '@notrecode/threads/contracts'
import { MessageLines } from '@notrecode/threads/timeline'
import { openThread, pendingCall, ThreadViewMessage, type ThreadViewModel, ThreadViewPart } from '@notrecode/threads/web/thread-view-part'
import { Effect } from 'effect'

/**
 * The page holds folded messages (`dropped` on a part) and reads the whole one when a person needs it: opened, copied,
 * searched, or waiting for their approval. `folded-page.test.ts` covers what the server leaves out.
 */

const message = (seq: number, parts: ReadonlyArray<MessagePart>): Message => ({
  id: `m${seq}`,
  thread: 't1',
  seq,
  author: { id: 'claude', kind: 'agent', installation: null },
  onBehalfOf: null,
  parts,
  at: seq,
  correlationId: `c${seq}`,
})
const cut = (dropped: number) => (dropped === 0 ? {} : { dropped })
const text = (value: string, dropped = 0): MessagePart => ({ _tag: 'Text', text: value, ...cut(dropped) })
const call = (callId: string, dropped = 0): MessagePart => ({ _tag: 'ToolCall', callId, tool: 'shell.run', input: { command: 'ls' }, ...cut(dropped) })
const result = (callId: string, output: string, dropped = 0): MessagePart => ({ _tag: 'ToolResult', callId, output, isError: false, ...cut(dropped) })

const holding = (messages: ReadonlyArray<Message>): ThreadViewModel => ({ ...openThread(ThreadViewPart.init().model, 't1', 'Fix login', undefined), messages })
const send = (model: ThreadViewModel, event: ThreadViewMessage) => ThreadViewPart.update(model, event)
const arrives = (model: ThreadViewModel, next: Message) =>
  send(model, ThreadViewMessage.ReceivedMessages({ event: { _tag: 'Delta', message: next, cursor: next.seq } }))
const answers = (model: ThreadViewModel, seq: number, messages: ReadonlyArray<Message>) =>
  send(model, ThreadViewMessage.ReceivedWhole({ threadId: 't1', opened: model.opened, seq, messages: [...messages] }))
const argsOf = (command: Command.Command<unknown, unknown>) => (command._tag === 'Interrupt' ? undefined : command.args)

/** The seqs of the whole reads a step asks for, one message each. */
const reads = (step: { readonly commands: ReadonlyArray<Command.Command<unknown, unknown>> }) =>
  step.commands
    .filter(command => command.name === 'LoadMessage')
    .map(argsOf)
    .map(args => (typeof args === 'object' && args !== null && 'seq' in args ? args.seq : undefined))

const searching = (model: ThreadViewModel, query: string) =>
  send(send(model, ThreadViewMessage.FindOpened({})).model, ThreadViewMessage.FindTyped({ value: query }))
/** The bar's server answer for one part of its question, as `messages.find` gives it. */
const foundOn = (
  model: ThreadViewModel,
  input: {
    readonly part: 'messages' | 'tools'
    readonly found: ReadonlyArray<{ readonly id: string; readonly seq: number; readonly callId: string; readonly count: number }>
    readonly newest: number
  },
) =>
  send(
    model,
    ThreadViewMessage.FoundMessages({
      threadId: 't1',
      opened: model.opened,
      query: model.find.query.trim(),
      kinds: [...model.find.kinds],
      part: input.part,
      found: [...input.found],
      newest: input.newest,
      searchedTo: null,
      toolsHidden: false,
    }),
  )
const asksOf = (step: { readonly commands: ReadonlyArray<Command.Command<unknown, unknown>> }) =>
  step.commands.filter(command => command._tag !== 'Interrupt' && command.name === 'FindMessages')

describe('a folded row that is opened', () => {
  it('opens a link to a folded report and leaves the preview in place for a retry if the read misses', () => {
    const page = holding([message(1, [text('First lines', 500)])])
    const linked = send(page, ThreadViewMessage.RevealedMessage({ messageId: 'm1', root: 'thread-scroll' }))
    assert.deepStrictEqual(reads(linked), [1])
    const missed = answers(linked.model, 1, [])
    assert.deepStrictEqual(missed.model.messages, page.messages)
    assert.deepStrictEqual(missed.model.failedWhole, ['m1'])
    const retry = send(missed.model, ThreadViewMessage.NeededWhole({ messageId: 'm1' }))
    assert.deepStrictEqual(reads(retry), [1])
    assert.deepStrictEqual(retry.model.failedWhole, [])
    const done = answers(retry.model, 1, [message(1, [text('First lines and the rest')])])
    assert.deepStrictEqual(done.model.messages[0]?.parts, [text('First lines and the rest')])
    assert.deepStrictEqual(answers(done.model, 1, []).model.failedWhole, [])
  })

  it('reads the message of a cut result once, draws it whole, and asks for nothing when it is opened again', () => {
    const page = holding([message(1, [call('c1')]), message(2, [result('c1', 'first line…', 900)])])
    const opened = send(page, ThreadViewMessage.ToggledTool({ callId: 'c1' }))
    assert.deepStrictEqual(reads(opened), [2], 'the result is cut, its call is not')
    const whole = answers(opened.model, 2, [message(2, [result('c1', 'first line and all the rest')])])
    assert.deepStrictEqual(whole.model.messages[1]?.parts, [result('c1', 'first line and all the rest')])
    const closed = send(whole.model, ThreadViewMessage.ToggledTool({ callId: 'c1' }))
    assert.deepStrictEqual([reads(closed), reads(send(closed.model, ThreadViewMessage.ToggledTool({ callId: 'c1' })))], [[], []])
  })

  it('reads a long message whose lines are unfolded, and a row nothing was left out of asks for nothing', () => {
    const page = holding([message(1, [text('A report…', 5_000)]), message(2, [text('Short.')])])
    assert.deepStrictEqual(reads(send(page, ThreadViewMessage.ToggledTool({ callId: MessageLines.key('m1') }))), [1])
    assert.deepStrictEqual(reads(send(page, ThreadViewMessage.ToggledTool({ callId: MessageLines.key('m2') }))), [])
  })

  it('reads a cut message that arrives under a row opened before it', () => {
    const opened = send(holding([message(1, [call('c1')])]), ThreadViewMessage.ToggledTool({ callId: 'c1' }))
    assert.deepStrictEqual(reads(opened), [])
    assert.deepStrictEqual(reads(arrives(opened.model, message(2, [result('c1', 'first line…', 900)]))), [2])
    assert.deepStrictEqual(reads(arrives(opened.model, message(2, [result('c2', 'first line…', 900)]))), [], 'another call’s row is closed')
  })

  it('keeps the fuller copy, ignores an answer for an earlier open, and adds no message the page does not hold', () => {
    const page = holding([message(5, [result('c1', 'all of it'), text('Words…', 40)])])
    assert.deepStrictEqual(answers(page, 5, [message(5, [result('c1', 'al…', 700), text('Words and more')])]).model.messages, page.messages)
    assert.deepStrictEqual(
      answers(page, 5, [message(5, [result('c1', 'all of it'), text('Words and more')]), message(9, [text('Far below')])]).model.messages.map(item => item.seq),
      [5],
    )
    const stale = send(page, ThreadViewMessage.ReceivedWhole({ threadId: 't1', opened: page.opened - 1, seq: 5, messages: [message(5, [text('Old')])] }))
    assert.deepStrictEqual(stale.model.messages, page.messages)
  })

  it('reads the message a copy needs', () => {
    const page = holding([message(3, [text('A report…', 5_000)])])
    assert.deepStrictEqual(reads(send(page, ThreadViewMessage.NeededWhole({ messageId: 'm3' }))), [3])
    assert.deepStrictEqual(reads(send(page, ThreadViewMessage.NeededWhole({ messageId: 'gone' }))), [])
  })
})

describe('a cut call waiting for approval', () => {
  it('says how much of the call is not shown, reads it at once, and then says nothing', () => {
    const page = holding([message(1, [call('c1', 1_200)])])
    const asked = send(
      page,
      ThreadViewMessage.ReceivedAgentEvent({ event: { _tag: 'ApprovalNeeded', runId: 'r1', threadId: 't1', step: 1, callId: 'c1', reason: 'Review' } }),
    )
    assert.deepStrictEqual(reads(asked), [1])
    assert.strictEqual(pendingCall(asked.model)?.cut, 1_200)
    assert.isUndefined(pendingCall(answers(asked.model, 1, [message(1, [call('c1')])]).model)?.cut)
  })
})

describe('find in a folded thread', () => {
  beforeAll(() => Effect.runPromise(ThreadViewPart.loadFind))
  const folded = holding([message(1, [text('A report…', 5_000)]), message(2, [call('c1')]), message(3, [result('c1', 'first line…', 900)])])

  it('opening the bar and typing reads no message; the server answers for the words', () => {
    const typed = searching(folded, 'needle')
    assert.deepStrictEqual(reads(send(folded, ThreadViewMessage.FindOpened({}))), [])
    assert.deepStrictEqual(reads(typed), [], 'typing reads no message: the server searches the words')
    assert.lengthOf(asksOf(typed), 1)
  })

  it('a server match in a cut mail opens its row, and that one message is read whole', () => {
    const typed = searching(folded, 'needle')
    const found = foundOn(typed.model, { part: 'messages', found: [{ id: 'm1', seq: 1, callId: '', count: 1 }], newest: 3 })
    assert.deepStrictEqual(reads(found), [1], 'the match sits in a cut message: its row is read whole')
    assert.include(found.model.expanded, MessageLines.key('m1'))
    const whole = answers(found.model, 1, [message(1, [text('A report with the needle at its end')])])
    assert.deepStrictEqual(
      whole.model.find.matches.map(match => match.messageId),
      ['m1'],
    )
    assert.include(whole.model.expanded, MessageLines.key('m1'), 'the row of the match is open')
  })

  it('a match inside a loaded tool preview reads its result and leaves the other previews alone', () => {
    const typed = send(folded, ThreadViewMessage.FindOpened({ query: 'needle', kinds: ['tools'] }))
    const found = foundOn(typed.model, { part: 'tools', found: [{ id: 'm3', seq: 3, callId: 'c1', count: 1 }], newest: 3 })
    assert.include(found.model.expanded, 'c1')
    assert.deepStrictEqual(reads(found), [3])
    const whole = answers(found.model, 3, [message(3, [result('c1', 'first line and the needle')])])
    assert.deepStrictEqual(reads(send(whole.model, ThreadViewMessage.FindStepped({ direction: 'older' }))), [])
  })

  it('a preview arriving during the first search is covered once the server gives its position', () => {
    const typed = searching(holding([message(1, [text('Hello')])]), 'needle')
    const arrived = arrives(typed.model, message(2, [text('Another report…', 3_000)]))
    assert.deepStrictEqual(asksOf(arrived), [])
    const behind = foundOn(arrived.model, { part: 'messages', found: [], newest: 1 })
    assert.lengthOf(asksOf(behind), 1)
    assert.deepInclude(argsOf(asksOf(behind)[0]!), { part: 'messages', after: 1 })
    const current = foundOn(arrived.model, { part: 'messages', found: [], newest: 2 })
    assert.deepStrictEqual(asksOf(current), [])
  })

  it('once the whole message is here the match stays the current one, and nothing is read again', () => {
    const found = foundOn(searching(folded, 'needle').model, { part: 'messages', found: [{ id: 'm1', seq: 1, callId: '', count: 1 }], newest: 3 })
    const whole = answers(found.model, 1, [message(1, [text('A report with the needle at its end')])])
    assert.strictEqual(whole.model.find.index, found.model.find.index)
    assert.deepStrictEqual(whole.model.find.matches[whole.model.find.index]?.messageId, 'm1')
    const again = foundOn(whole.model, { part: 'messages', found: [{ id: 'm1', seq: 1, callId: '', count: 1 }], newest: 3 })
    assert.deepStrictEqual(reads(again), [], 'the same answer reads nothing again')
    assert.strictEqual(again.model.find.matches[again.model.find.index]?.messageId, 'm1')
  })

  it('a cut message that arrives while the bar is open makes the bar ask the server for what is newer', () => {
    const answered = foundOn(searching(holding([message(1, [text('Hello')])]), 'needle').model, { part: 'messages', found: [], newest: 1 })
    const arrived = arrives(answered.model, message(2, [text('Another report…', 3_000)]))
    assert.deepInclude(argsOf(asksOf(arrived)[0]!), { query: 'needle', part: 'messages', after: 1 })
    assert.deepStrictEqual(asksOf(arrives(answered.model, message(2, [text('Short.')]))), [], 'a whole arrival is counted from the loaded text')
    assert.deepStrictEqual(asksOf(arrives(answered.model, message(2, [result('c1', 'first line…', 900)]))), [], 'a tool result has no message text to search')
  })
})
