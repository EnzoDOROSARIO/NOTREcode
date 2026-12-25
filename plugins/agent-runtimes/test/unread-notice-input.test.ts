import { assert, describe, it } from '@effect/vitest'
import { unreadNoticeKind } from '@notrecode/agent-runtime-contracts/ids'
import type { Message } from '@notrecode/threads/contracts'
import { ExternalThreadHistory } from '../src/history.ts'

const message = (seq: number, author: Message['author'], parts: Message['parts']): Message => ({
  id: `m${seq}`,
  thread: 't1',
  seq,
  author,
  parts,
  onBehalfOf: null,
  correlationId: `c${seq}`,
  at: 0,
})
const mail = (seq: number) => message(seq, { kind: 'automation', id: 'mail:agent:claude-code', installation: null }, [{ _tag: 'Text', text: 'an order' }])
const notice = (seq: number) =>
  message(seq, { kind: 'agent', id: 'agent:claude-code', installation: null }, [
    { _tag: 'Text', text: 'The latest messages in this thread have not been read.' },
    { _tag: 'Extension', kind: unreadNoticeKind, data: {} },
  ])

describe('the notice that input waits', () => {
  it('is no input another runtime has to read, so a stopped turn is not followed by one for it', () => {
    const pending = ExternalThreadHistory.pending([mail(1), notice(2)], { after: 1, through: 3, agent: 'codex' })
    assert.deepStrictEqual(pending, [])
  })

  it('leaves the mail before it as input', () => {
    const pending = ExternalThreadHistory.pending([mail(1), notice(2)], { after: 0, through: 3, agent: 'codex' })
    assert.deepStrictEqual(
      pending.map(each => each.seq),
      [1],
    )
  })
})
