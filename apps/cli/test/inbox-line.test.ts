import { assert, describe, it } from '@effect/vitest'
import type { AttentionItem } from '@maocode/inbox/contracts'
import { itemLine } from '@maocode/inbox/lines'

const item = (fields: Partial<AttentionItem>): AttentionItem => ({
  id: 'i1',
  participant: { id: 'me', kind: 'human', installation: null },
  thread: 't1',
  runId: null,
  kind: 'notification',
  needsYou: false,
  title: 'Review: default finished (1 files)',
  body: '',
  url: null,
  source: null,
  status: 'unread',
  createdAt: 0,
  updatedAt: 0,
  ...fields,
})

describe('mao inbox rows name the command that acts on them (dogfooding F13)', () => {
  it('a review row names `mao review show`, an approval `mao runs approve`, a failure `mao runs show`', () => {
    assert.match(itemLine(item({ source: { kind: 'review', id: 'run-1-r1' } })), /\tmao review show run-1-r1$/u)
    assert.match(itemLine(item({ kind: 'needsApproval', runId: 'run-2', needsYou: true })), /\trun run-2\tmao runs approve run-2$/u)
    assert.match(itemLine(item({ kind: 'failed', runId: 'run-3', needsYou: true })), /\tmao runs show run-3$/u)
    assert.match(itemLine(item({ kind: 'finished', runId: 'run-4' })), /\trun run-4$/u, 'nothing to do on a finished run')
  })

  it('a review the notification center published still names `mao review show`', () => {
    const notification = {
      producer: 'reviews',
      kind: 'reviews.requested',
      kindVersion: 1,
      eventId: 'e1',
      severity: 'ready' as const,
      subject: { kind: 'review', id: 'run-5-r1', thread: 't1' },
      actions: [],
      groupKey: 'review:run-5-r1',
    }
    assert.match(itemLine({ ...item({ kind: 'finished' }), notification }), /\tt1\tmao review show run-5-r1$/u)
  })
})
