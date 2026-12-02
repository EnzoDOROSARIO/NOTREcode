import { assert, describe, it } from '@effect/vitest'
import { inventory } from '../cutover-inventory.ts'

const a = 'a'.repeat(40)
const b = 'b'.repeat(40)
const c = 'c'.repeat(40)
const input = {
  pending: ['pending', 'duplicate'],
  attempts: [{ orderKey: 'popped', state: 'unknown' }],
  legacy: [
    { orderKey: 'moved', branch: 'moved', tip: a },
    { orderKey: 'rebased', branch: 'rebased', tip: a, landedCommit: b },
  ],
  observations: [
    { branch: 'moved', tip: c, verdict: 'not-pushed' },
    { branch: 'rebased', tip: a, verdict: 'published', publishedCommit: b, onMain: true },
  ],
  native: [
    { orderKey: 'duplicate', threadId: 't1', runId: 'r1' },
    { orderKey: 'native', threadId: 't2', runId: 'r2' },
  ],
}

describe('cutover inventory', () => {
  it('holds ambiguity and recognizes independently verified rebased publication', () => {
    const rows = inventory(JSON.stringify(input))
    assert.deepEqual(Object.fromEntries(rows.map(row => [row.orderKey, row.status])), {
      pending: 'legacy-only',
      duplicate: 'hold',
      popped: 'hold',
      moved: 'hold',
      rebased: 'published',
      native: 'native-only',
    })
    assert.equal(rows.length, 6)
    assert.isTrue(rows.every(row => row.reason.length > 0))
  })
  it('rejects malformed or conflicting evidence', () => {
    assert.throws(() => inventory(JSON.stringify({ ...input, legacy: [{ orderKey: 'bad', branch: 'x', tip: 'abc' }] })))
    assert.throws(() => inventory(JSON.stringify({ ...input, observations: [input.observations[0], input.observations[0]] })))
  })
  it('holds a receipt without independent main verification and missing reads', () => {
    const rows = inventory(JSON.stringify({ ...input, observations: [] }))
    assert.equal(rows.find(row => row.orderKey === 'rebased')?.status, 'hold')
    assert.equal(rows.find(row => row.orderKey === 'moved')?.status, 'hold')
  })
})
