import { assert, describe, it } from '@effect/vitest'
import { makeRowKey, threadIdOfRowKey } from '@notrecode/web-plugin'

describe('thread list row keys', () => {
  it('a top row is its thread id and a nested row is its thread id under its parent row key', () => {
    assert.strictEqual(makeRowKey('lead'), 'lead')
    assert.strictEqual(makeRowKey('lead', 'coordinator'), 'lead@coordinator')
    assert.strictEqual(makeRowKey('executor', makeRowKey('lead', 'coordinator')), 'executor@lead@coordinator')
  })

  it('reads the thread id before the first @, the whole key when there is none', () => {
    assert.strictEqual(threadIdOfRowKey('lead'), 'lead')
    assert.strictEqual(threadIdOfRowKey('lead@coordinator'), 'lead')
    assert.strictEqual(threadIdOfRowKey('executor@lead@coordinator'), 'executor')
    assert.strictEqual(threadIdOfRowKey(makeRowKey('executor', makeRowKey('lead', 'coordinator'))), 'executor')
  })
})

it('keeps literal @ and escape sequences distinct from a nested row', () => {
  const parent = makeRowKey('coord@home')
  const nested = makeRowKey('worker@%40', parent)
  assert.notStrictEqual(nested, makeRowKey('worker@%40@coord@home'))
  assert.strictEqual(threadIdOfRowKey(nested), 'worker@%40')
  assert.strictEqual(threadIdOfRowKey(parent), 'coord@home')
})
