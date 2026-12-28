import { assert, describe, it } from '@effect/vitest'
import { cacheFloor } from '../src/ui/usage-cache-floor.ts'

describe('the cache hit chart axis', () => {
  it('starts at zero when nothing is measured', () => {
    assert.strictEqual(cacheFloor([]), 0)
    assert.strictEqual(cacheFloor([null, null]), 0)
  })

  it('starts a few points under the lowest hit, in steps of five: 83 starts at 80', () => {
    assert.strictEqual(cacheFloor([88, 83, 86]), 80)
  })

  it('starts one point under a hit that is exactly on a step: 95 starts at 90', () => {
    assert.strictEqual(cacheFloor([95, 97]), 90)
  })

  it('never starts below zero: 0.5 starts at 0', () => {
    assert.strictEqual(cacheFloor([0.5, 80]), 0)
  })

  it('ignores the buckets too small to say (null): they are not drawn and do not move the axis', () => {
    assert.strictEqual(cacheFloor([null, 83, null]), 80)
    assert.strictEqual(cacheFloor([null, 40, null]), 35)
  })
})
