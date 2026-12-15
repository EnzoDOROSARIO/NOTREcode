import { assert, describe, it } from '@effect/vitest'
import { ContextCards } from '@notrecode/runtime-contracts/context-cards'
import { Schema } from 'effect'
import { checksDone } from '../src/contracts.ts'
import { checksCard } from '../src/ui-metadata.ts'

/**
 * The context column's Checks card (owner round 39), drawn from a `checks.done` answer decoded with the operation's own
 * output Schema, so a field the card names that the answer lost fails here instead of drawing an empty card.
 */
const result = (checkId: string, status: 'passed' | 'failed') => ({
  checkId,
  label: checkId === 'lint' ? 'Lint' : 'Test',
  status,
  required: true,
  exitCode: status === 'passed' ? 0 : 1,
  startedAt: 100,
  durationMs: 10,
  output: '',
  tests: null,
})
const verdict = (status: 'passed' | 'failed') =>
  Schema.decodeUnknownSync(checksDone.output)({
    done: status === 'passed',
    freshness: 'current',
    reason: status === 'passed' ? 'Every required check passed' : 'Test failed',
    run: {
      id: 'r1',
      threadId: 't1',
      root: '/w',
      revision: null,
      trigger: 'manual',
      by: 'agent:coder',
      startedAt: 100,
      durationMs: 20,
      status,
      skipped: [],
      summary: status === 'passed' ? '2 passed' : '1 of 2 failed',
      results: [result('lint', 'passed'), result('test', status)],
    },
  })

describe('the Checks card', () => {
  it('needs the person when the newest receipt failed, with one mark per check, and says when it arrived after the last look', () => {
    const failed = ContextCards.view({
      now: 0,
      card: checksCard,
      answer: Schema.decodeUnknownSync(Schema.Json)(Schema.encodeSync(checksDone.output)(verdict('failed'))),
      threadId: 't1',
      since: 50,
    })
    assert.strictEqual(failed?.needs, 'Checks failed: 1 of 2 failed')
    assert.strictEqual(failed?.delta, 'New run')
    assert.deepStrictEqual(
      failed?.rows.map(row => [row.label, row.state]),
      [
        ['Lint', 'passed'],
        ['Test', 'failed'],
      ],
    )
    const passed = ContextCards.view({
      now: 0,
      card: checksCard,
      answer: Schema.decodeUnknownSync(Schema.Json)(Schema.encodeSync(checksDone.output)(verdict('passed'))),
      threadId: 't1',
      since: 200,
    })
    assert.strictEqual(passed?.needs, null)
    assert.strictEqual(passed?.delta, null, 'seen already')
    assert.strictEqual(
      ContextCards.view({ now: 0, card: checksCard, answer: { done: false, freshness: 'unknown', reason: 'No run yet', run: null }, threadId: 't1' }),
      null,
    )
  })
})
