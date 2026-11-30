import { assert, describe, it } from '@effect/vitest'
import { isVersionRange, satisfiesRange } from '../src/version-range.ts'

/** The npm range subset a manifest may pin: full versions, partials, wildcards, `^`, `~`, comparators, sets and unions. */
const table: ReadonlyArray<readonly [version: string, range: string, expected: boolean]> = [
  ['1.2.3', '1.2.3', true],
  ['1.2.4', '1.2.3', false],
  ['1.2.9', '1.2', true],
  ['1.3.0', '1.2', false],
  ['1.9.0', '1', true],
  ['2.0.0', '1', false],
  ['1.4.0', '^1.2.3', true],
  ['2.0.0', '^1.2.3', false],
  ['1.2.2', '^1.2.3', false],
  ['0.1.9', '^0.1.2', true],
  ['0.2.0', '^0.1.2', false],
  ['0.0.3', '^0.0.3', true],
  ['0.0.4', '^0.0.3', false],
  ['1.2.9', '~1.2.3', true],
  ['1.3.0', '~1.2.3', false],
  ['1.9.0', '~1', true],
  ['2.0.0', '>=1.2.0', true],
  ['1.1.9', '>=1.2.0', false],
  ['1.9.9', '<2', true],
  ['2.0.0', '<2', false],
  ['2.0.0-beta.1', '<2', false],
  ['2.0.9', '<2.1', true],
  ['2.1.0', '<2.1', false],
  ['2.1.0-beta.1', '<2.1', false],
  ['2.0.0-beta.1', '<2.x', false],
  ['2.1.0-beta.1', '<2.1.0-beta.2', true],
  ['2.1.0', '<2.1.0-beta.2', false],
  ['2.5.0', '>1.2', true],
  ['1.2.9', '>1.2', false],
  ['1.2.9', '<=1.2', true],
  ['1.3.0', '<=1.2', false],
  ['1.5.0', '>=1.2 <2', true],
  ['2.1.0', '>=1.2 <2', false],
  ['2.0.0-beta.1', '>=1.5 <2', false],
  ['3.1.0', '^1 || ^3', true],
  ['2.1.0', '^1 || ^3', false],
  ['9.9.9', '*', true],
  ['9.9.9', '', true],
  ['1.2.7', '1.2.x', true],
  ['2.0.0-beta.1', '^1', false],
  ['2.0.0-beta.1', '>=2.0.0-beta.0', true],
  ['1.0.0', '>= 1.0.0', true],
]

describe('satisfiesRange', () => {
  for (const [version, range, expected] of table) {
    it(`${version} ${expected ? 'satisfies' : 'does not satisfy'} ${range === '' ? 'the empty range' : range}`, () => {
      assert.strictEqual(satisfiesRange({ version, range }), expected)
    })
  }

  it('treats an unparseable version as unsatisfied', () => {
    assert.isFalse(satisfiesRange({ version: 'next', range: '*' }))
  })
})

describe('isVersionRange', () => {
  for (const range of new Set(table.map(([, range]) => range))) {
    it(`accepts ${range === '' ? 'the empty range' : range}`, () => {
      assert.isTrue(isVersionRange(range))
    })
  }

  for (const range of ['1.2.3 - 2.0.0', 'abc', '^', '1.2.3.4']) {
    it(`rejects ${range}`, () => {
      assert.isFalse(isVersionRange(range))
    })
  }
})
