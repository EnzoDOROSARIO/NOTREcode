import { assert, describe, it } from '@effect/vitest'
import { Frozen } from '../frozen.ts'

describe('a frozen list only shrinks', () => {
  it('fails a new key and a count above frozen, and a frozen key that offends less', () => {
    const frozen = new Map([
      ['a.ts', 2],
      ['b.ts', 1],
      ['c.ts', 3],
    ])
    const found = new Map([
      ['a.ts', 3],
      ['b.ts', 1],
      ['c.ts', 1],
      ['d.ts', 1],
    ])
    assert.deepStrictEqual(Frozen.verdict({ found, frozen, counted: true }), {
      grown: ['a.ts (3, frozen 2)', 'd.ts (1, frozen 0)'],
      stale: ['c.ts (1, frozen 3)'],
    })
    assert.deepStrictEqual(Frozen.verdict({ found: new Map([['b.ts', 1]]), frozen, counted: false }), { grown: [], stale: ['a.ts', 'c.ts'] })
    assert.deepStrictEqual(Frozen.verdict({ found: frozen, frozen, counted: true }), { grown: [], stale: [] }, 'an unchanged tree is green')
  })
})
