import { assert, describe, it } from '@effect/vitest'
import { makePlanCache } from '../src/plan-cache.ts'

describe('makePlanCache', () => {
  it('a read hit is the most recently used entry, so it survives the next insertion', () => {
    const cache = makePlanCache<number>(2)
    cache.set('a', 1)
    cache.set('b', 2)
    assert.strictEqual(cache.get('a'), 1)
    cache.set('c', 3)
    assert.strictEqual(cache.get('a'), 1, 'a was read, so b is the victim')
    assert.strictEqual(cache.get('b'), undefined)
    assert.strictEqual(cache.get('c'), 3)
  })

  it('replacing a key refreshes its recency instead of leaving it the oldest', () => {
    const cache = makePlanCache<number>(2)
    cache.set('a', 1)
    cache.set('b', 2)
    cache.set('a', 10)
    cache.set('c', 3)
    assert.strictEqual(cache.get('a'), 10, 'a was explicitly refreshed at capacity, so it stays with the latest value')
    assert.strictEqual(cache.get('b'), undefined, 'a plain Map set would have kept a oldest and evicted it')
    assert.strictEqual(cache.get('c'), 3)
  })
})
