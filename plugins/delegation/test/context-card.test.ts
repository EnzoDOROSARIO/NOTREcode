import { assert, describe, it } from '@effect/vitest'
import { ContextCards } from '@maocode/runtime-contracts/context-cards'
import { Schema } from 'effect'
import { delegationActivity } from '../src/contracts.ts'
import { subagentsCard } from '../src/ui-metadata.ts'

/**
 * The context column's Subagents card (owner round 39, t3code's "Lineage · 4 running"), drawn from a
 * `delegation.activity` answer decoded with the operation's own output Schema.
 */
const child = (threadId: string, title: string, startedAt: number) => ({
  threadId,
  runId: `run-${threadId}`,
  title,
  task: `Do ${title}`,
  agent: null,
  model: null,
  state: 'running',
  startedAt,
  toolCalls: 3,
  lastMessage: null,
})

describe('the Subagents card', () => {
  it('lists each child still working with its live timer and a press that opens its thread, and draws nothing with none', () => {
    const answer = Schema.decodeUnknownSync(Schema.Json)(
      Schema.encodeSync(delegationActivity.output)([child('c1', 'Share link docs', 100), child('c2', 'Share link tests', 300)]),
    )
    const card = ContextCards.view({ card: subagentsCard, answer, threadId: 'parent', since: 200 })
    assert.strictEqual(card?.summary, '2 running')
    assert.strictEqual(card?.delta, '1 started since you looked')
    assert.deepStrictEqual(
      card?.rows.map(row => [row.label, row.detail, row.state, row.since, row.open]),
      [
        ['Share link docs', 'Do Share link docs', 'running', 100, { command: 'page.thread.open', input: { threadId: 'c1' } }],
        ['Share link tests', 'Do Share link tests', 'running', 300, { command: 'page.thread.open', input: { threadId: 'c2' } }],
      ],
    )
    assert.deepStrictEqual(card?.actions[0]?.input, { kind: 'subagents', params: { threadId: 'parent' } })
    assert.strictEqual(ContextCards.view({ card: subagentsCard, answer: [], threadId: 'parent' }), null)
  })
})
