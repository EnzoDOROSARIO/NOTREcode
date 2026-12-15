import { assert, describe, it } from '@effect/vitest'
import type { Message } from '@notrecode/threads/contracts'
import { openThread, Recording, ThreadViewMessage, type ThreadViewModel, ThreadViewPart } from '@notrecode/threads/web/thread-view-part'
import { Schema } from 'effect'

/**
 * A thread the reader never read (`threads.seen` answers place 0: an imported thread, one shared with them) opens with
 * no "Since you left" line, as a thread read to its end does, and its place follows what the page shows from then on. A
 * long absence after that open draws the line above what arrived meanwhile.
 */

const decode = Schema.decodeUnknownSync(ThreadViewMessage)

const minute = 60_000

const message = (seq: number): Message => ({
  id: `m${seq}`,
  thread: 't1',
  seq,
  parts: [{ _tag: 'Text', text: `#${seq}` }],
  author: { id: seq % 2 === 0 ? 'agent:default' : 'alice', kind: seq % 2 === 0 ? 'agent' : 'human', installation: null },
  onBehalfOf: null,
  correlationId: `c${seq}`,
  at: seq * minute,
})

const send = (model: ThreadViewModel, next: ThreadViewMessage) => ThreadViewPart.update(model, next)

const sinceRows = (model: ThreadViewModel) => Recording.timeline(model).items.filter(item => item._tag === 'Since')

/** Alice's first open of a four-message thread she never read. */
const firstOpen = () => {
  const opened = openThread(ThreadViewPart.init().model, 't1', 'Thread', undefined)
  const known = send(opened, ThreadViewMessage.ReceivedContext({ me: 'alice', agentId: 'default', model: 'scripted/default', agents: {}, profiles: [] })).model
  const placed = send(known, ThreadViewMessage.ReceivedSeen({ thread: 't1', seq: 0, at: null })).model
  const messages = [1, 2, 3, 4].map(message)
  return send(placed, decode({ _tag: 'ReceivedMessages', event: { _tag: 'Snapshot', thread: 't1', messages, cursor: 4 } })).model
}

describe('a thread the reader never read', () => {
  it('opens with no line', () => {
    assert.lengthOf(sinceRows(firstOpen()), 0)
  })

  it('draws the line above what arrived during a long absence after that open', () => {
    const left = send(firstOpen(), ThreadViewMessage.Left({ at: 10 * minute })).model
    const arrived = send(left, decode({ _tag: 'ReceivedMessages', event: { _tag: 'Delta', message: message(6), cursor: 6 } })).model
    const back = send(arrived, ThreadViewMessage.Returned({ at: 20 * minute }))
    assert.deepStrictEqual(
      back.commands.map(command => command.name),
      ['ReadPlace'],
      'the page reads the server place back',
    )
    const landed = send(back.model, ThreadViewMessage.ReceivedPlace({ thread: 't1', seq: 4 })).model
    assert.deepStrictEqual(
      sinceRows(landed).map(item => item.seq),
      [4],
    )
  })
})
