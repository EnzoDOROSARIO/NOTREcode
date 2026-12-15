import { assert, describe, it } from '@effect/vitest'
import { advanceBaselineState, formatBaselineState, parseBaselineState, pendingShards } from '../state.ts'

describe('the baseline partial result', () => {
  it('round-trips the reds of finished shards and the shards not run', () => {
    const state = { total: 17, missing: [3, 7], reds: ['apps/web/test/a.system.test.ts > a', 'apps/web/test/b.system.test.ts'] }
    assert.deepEqual(parseBaselineState(formatBaselineState(state)), state)
  })

  it('resumes only the missing shards against the same total', () => {
    const state = parseBaselineState(formatBaselineState({ total: 17, missing: [3, 7], reds: [] }))
    assert.ok(state !== undefined)
    assert.deepEqual(pendingShards(state), [
      { index: 3, total: 17 },
      { index: 7, total: 17 },
    ])
  })

  it('keeps earlier reds and clears a shard once it has a summary', () => {
    const prior = { total: 6, missing: [2, 5], reds: ['apps/web/test/a.system.test.ts > a'] }
    const next = advanceBaselineState({
      prior,
      total: 6,
      finished: [{ shard: { index: 2, total: 6 }, reds: ['apps/web/test/b.system.test.ts > b'] }],
      missing: [{ shard: { index: 5, total: 6 }, message: 'timed out twice' }],
    })
    assert.deepEqual(next, {
      total: 6,
      missing: [5],
      reds: ['apps/web/test/a.system.test.ts > a', 'apps/web/test/b.system.test.ts > b'],
    })
    assert.deepEqual(advanceBaselineState({ prior, total: 6, finished: [{ shard: { index: 5, total: 6 }, reds: [] }], missing: [] }), {
      total: 6,
      missing: [2],
      reds: ['apps/web/test/a.system.test.ts > a'],
    })
  })
})
