import { assert, describe, it } from '@effect/vitest'
import { planFill } from '../src/fill.ts'

const plan = (input: Partial<Parameters<typeof planFill>[0]>) => planFill({ active: 0, target: 12, load: 1, loadBelow: 14, ready: 10, max: 6, ...input })

describe('how many ready items a fill starts', () => {
  it('starts the gap to the target, capped by the ready queue and max', () => {
    assert.deepStrictEqual(plan({ active: 8 }), { start: 4, refused: 'none' })
    assert.deepStrictEqual(plan({ active: 8, ready: 3 }), { start: 3, refused: 'none' })
    assert.deepStrictEqual(plan({ active: 8, max: 2 }), { start: 2, refused: 'none' })
  })

  it('starts nothing at target or above it', () => {
    assert.deepStrictEqual(plan({ active: 12 }), { start: 0, refused: 'atTarget' })
    assert.deepStrictEqual(plan({ active: 20 }), { start: 0, refused: 'atTarget' })
  })

  it('starts nothing when the host load is at or past the gate', () => {
    assert.deepStrictEqual(plan({ active: 8, load: 15 }), { start: 0, refused: 'load' })
    assert.deepStrictEqual(plan({ active: 8, load: 14 }), { start: 0, refused: 'load' })
  })

  it('starts nothing when the host load is unknown', () => {
    assert.deepStrictEqual(plan({ active: 8, load: null }), { start: 0, refused: 'loadUnknown' })
  })

  it('starts nothing when the ready queue is empty and the band has a deficit', () => {
    assert.deepStrictEqual(plan({ active: 8, ready: 0 }), { start: 0, refused: 'emptyQueue' })
  })
})
