import { assert, describe, it } from 'vitest'
import { ownedCall } from '../src/on-server.ts'

/**
 * `notre landing enqueue --thread <thread>` queues the same integration entry as `notre integrations enqueue`, so it goes to
 * the live `notre serve` that pumps the queue. A revision (`notre landing enqueue <id12> <bookmark>`) goes to the fleet
 * ledger, which has no pump: it stays in the calling process, where the turn's thread still signs its `by=` column.
 */
describe('landing.enqueue: which calls the installation owns', () => {
  it('sends a thread source to the installation, named by its field or by `source`', () => {
    assert.isTrue(ownedCall({ operationId: 'landing.enqueue', input: { thread: 'th-1' } }))
    assert.isTrue(ownedCall({ operationId: 'landing.enqueue', input: { source: 'thread', thread: 'th-1', description: 'd' } }))
  })

  it('keeps a revision in this process, whatever else the input carries', () => {
    assert.isFalse(ownedCall({ operationId: 'landing.enqueue', input: { id: 'abcdef012345', bookmark: 'l-x' } }))
    assert.isFalse(ownedCall({ operationId: 'landing.enqueue', input: { source: 'revision', id: 'abcdef012345', bookmark: 'l-x' } }))
    assert.isFalse(ownedCall({ operationId: 'landing.enqueue', input: { source: 'revision', thread: 'th-1' } }))
  })

  it('still owns the integrations queue mutations and nothing else', () => {
    assert.isTrue(ownedCall({ operationId: 'integrations.enqueue', input: { thread: 'th-1' } }))
    assert.isTrue(ownedCall({ operationId: 'integrations.cancel', input: { id: 'e-1' } }))
    assert.isFalse(ownedCall({ operationId: 'landing.drop', input: { bookmark: 'l-x' } }))
  })
})
