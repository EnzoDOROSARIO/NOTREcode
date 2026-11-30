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
    assert.deepStrictEqual(cache.stats(), { size: 2, capacity: 2, evictions: 1 })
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
    assert.deepStrictEqual(cache.stats(), { size: 2, capacity: 2, evictions: 1 })
  })

  it('replacement alone never counts as an eviction', () => {
    const cache = makePlanCache<number>(2)
    cache.set('a', 1)
    cache.set('b', 2)
    cache.set('a', 10)
    cache.set('b', 20)
    assert.deepStrictEqual(cache.stats(), { size: 2, capacity: 2, evictions: 0 })
    assert.strictEqual(cache.get('a'), 10)
    assert.strictEqual(cache.get('b'), 20)
  })

  it('a zero capacity cache keeps nothing and counts each drop', () => {
    const cache = makePlanCache<number>(0)
    cache.set('a', 1)
    assert.strictEqual(cache.get('a'), undefined)
    assert.deepStrictEqual(cache.stats(), { size: 0, capacity: 0, evictions: 1 })
    cache.set('b', 2)
    assert.deepStrictEqual(cache.stats(), { size: 0, capacity: 0, evictions: 2 })
  })

  it('stats report the capacity it was built with and the entries it holds', () => {
    const cache = makePlanCache<string>(3)
    assert.deepStrictEqual(cache.stats(), { size: 0, capacity: 3, evictions: 0 })
    cache.set('plan:t1', 'first')
    cache.set('plan:t2', 'second')
    assert.deepStrictEqual(cache.stats(), { size: 2, capacity: 3, evictions: 0 })
    assert.strictEqual(cache.get('missing'), undefined)
    assert.deepStrictEqual(cache.stats(), { size: 2, capacity: 3, evictions: 0 }, 'a miss neither grows nor evicts')
  })
})
