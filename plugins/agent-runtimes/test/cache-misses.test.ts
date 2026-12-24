import { assert, describe, it } from '@effect/vitest'
import type { PromptCall } from '@notrecode/agent-runtime-contracts/turn'
import { cacheHolder, CacheMissTally, missesOf } from '../src/cache-misses.ts'

const hour = 60 * 60_000
const call = (tokens: number, over: Partial<PromptCall> = {}): PromptCall => ({
  tokens,
  lifetimeMs: hour,
  at: 0,
  account: 'work',
  model: 'claude-opus-5-6',
  ...over,
})
const none = { newText: 0, compaction: 0, expired: 0, rewritten: 0, firstCall: 0, switched: 0, unclassified: 0 }

describe('the account whose cache holds a session', () => {
  const turn = { model: 'opus', now: hour - 1, refreshedAt: null }

  it('is the one its latest request ran as, until the cache it wrote expires', () => {
    assert.strictEqual(cacheHolder(call(100_000), turn), 'work')
    assert.isNull(cacheHolder(call(100_000), { ...turn, now: hour }))
    assert.isNull(cacheHolder(call(100_000, { lifetimeMs: 5 * 60_000 }), turn))
  })

  it('holds it longer when a ping renewed the cache', () => {
    assert.strictEqual(cacheHolder(call(100_000), { ...turn, now: 1.5 * hour, refreshedAt: 0.9 * hour }), 'work')
    assert.isNull(cacheHolder(call(100_000), { ...turn, now: 1.9 * hour, refreshedAt: 0.9 * hour }))
  })

  it('is nobody for another model, for a request of unknown time and for a session that starts', () => {
    assert.isNull(cacheHolder(call(100_000), { ...turn, model: 'claude-sonnet-5-6' }))
    assert.strictEqual(cacheHolder(call(100_000), { ...turn, model: null }), 'work')
    assert.isNull(cacheHolder(call(100_000, { at: null }), turn))
    assert.isNull(cacheHolder(undefined, turn))
  })
})

describe('what caused a request’s cache misses', () => {
  it('names the text the prompt gained, and the first prompt of a session', () => {
    assert.deepStrictEqual(missesOf(call(100_000), call(104_000), 100_000), { ...none, newText: 4_000 })
    assert.deepStrictEqual(missesOf(null, call(40_000), 12_000), { ...none, firstCall: 28_000 })
  })

  it('names a compaction by the shorter prompt after it', () => {
    assert.deepStrictEqual(missesOf(call(166_000), call(45_000), 20_000), { ...none, compaction: 25_000 })
  })

  it('tells an expired cache from a prompt that changed, by the lifetime the previous request wrote with', () => {
    const later = call(104_000, { at: 6 * 60_000 })
    assert.deepStrictEqual(missesOf(call(100_000), later, 0), { ...none, newText: 4_000, rewritten: 100_000 })
    assert.deepStrictEqual(missesOf(call(100_000, { lifetimeMs: 5 * 60_000 }), later, 0), { ...none, newText: 4_000, expired: 100_000 })
  })

  it('names another account or model before the clock, and takes an alias for its model', () => {
    const switched = { ...none, newText: 4_000, switched: 100_000 }
    assert.deepStrictEqual(missesOf(call(100_000), call(104_000, { account: 'home', at: 2 * hour }), 0), switched)
    assert.deepStrictEqual(missesOf(call(100_000), call(104_000, { model: 'claude-sonnet-5-6' }), 0), switched)
    assert.deepStrictEqual(missesOf(call(100_000, { model: 'opus' }), call(104_000), 0), { ...none, newText: 4_000, rewritten: 100_000 })
  })

  it('says it cannot tell when nobody saw the previous request, or when it happened', () => {
    assert.deepStrictEqual(missesOf(undefined, call(104_000), 4_000), { ...none, unclassified: 100_000 })
    assert.deepStrictEqual(missesOf(call(100_000), call(104_000, { at: null }), 0), { ...none, newText: 4_000, unclassified: 100_000 })
  })
})

describe('the causes of one usage row', () => {
  it('counts a request once however many lines name it, and carries the previous one into the next row', () => {
    const tally = new CacheMissTally()
    tally.start(null)
    tally.add('a', 0, call(10_000))
    tally.add('a', 0, call(10_000))
    tally.add('b', 10_000, call(12_000))
    assert.deepStrictEqual(tally.take(12_000), { ...none, firstCall: 10_000, newText: 2_000 })
    tally.add('c', 12_000, call(13_000))
    assert.deepStrictEqual(tally.take(1_000), { ...none, newText: 1_000 })
  })

  it('adds up to the row: what no request explains is unclassified, and more than the row holds is scaled to it', () => {
    const tally = new CacheMissTally()
    tally.start(null)
    tally.add('a', 0, call(10_000))
    assert.deepStrictEqual(tally.take(15_000), { ...none, firstCall: 10_000, unclassified: 5_000 })
    tally.add('b', 10_000, call(14_000))
    assert.deepStrictEqual(tally.take(1_000), { ...none, newText: 1_000 })
  })

  it('is absent when no request was seen, never zero', () => {
    assert.isUndefined(new CacheMissTally().take(5_000))
  })
})
