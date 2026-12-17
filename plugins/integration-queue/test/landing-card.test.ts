import { assert, describe, it } from '@effect/vitest'
import { ContextCards } from '@notrecode/runtime-contracts/context-cards'
import { Schema } from 'effect'
import { integrationsList } from '../src/contracts.ts'
import { landingCard } from '../src/ui-metadata.ts'

/**
 * The context column's Landing card (owner 2026-12-17, item 2), drawn from an `integrations.list` answer encoded with the
 * operation's own output Schema, so a field the card names that the answer lost fails here.
 */
const entry = (status: 'queued' | 'running') => ({
  id: 'i1',
  thread: 't1',
  project: '/repo',
  base: 'main',
  target: '/repo#main',
  status,
  attempts: status === 'running' ? 1 : 0,
  runId: null,
  description: 'Fix the login retry',
  requestedBy: { id: 'local', kind: 'human', installation: null },
  enqueuedAt: 100,
  startedAt: null,
  settledAt: null,
  checkRunId: null,
  conflicts: [],
  failedChecks: [],
  note: null,
})
const answer = (entries: ReadonlyArray<ReturnType<typeof entry>>) =>
  Schema.decodeUnknownSync(Schema.Json)(Schema.encodeSync(integrationsList.output)(Schema.decodeUnknownSync(integrationsList.output)(entries)))

describe('the Landing card', () => {
  it('shows the thread’s landing while it is in flight, with the way to the queue', () => {
    const card = ContextCards.view({ now: 0, card: landingCard, answer: answer([entry('running')]), threadId: 't1' })
    assert.strictEqual(card?.summary, '1 landing in flight')
    assert.deepStrictEqual(
      card?.rows.map(row => [row.label, row.state]),
      [['Fix the login retry', 'running']],
    )
    assert.deepStrictEqual(
      card?.actions.map(action => action.command),
      ['page.panel.open'],
    )
  })

  it('draws nothing once nothing of the thread is queued or landing', () => {
    assert.isNull(ContextCards.view({ now: 0, card: landingCard, answer: answer([]), threadId: 't1' }))
  })
})
