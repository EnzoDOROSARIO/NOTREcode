import { assert, describe, it } from '@effect/vitest'
import { Option } from 'effect'
import { checkersOverride } from '../limits.ts'

describe('checker bound', () => {
  it('takes the count it is given inside the range tsrs accepts', () => {
    assert.deepStrictEqual(checkersOverride('1'), Option.some(1))
    assert.deepStrictEqual(checkersOverride(' 8 '), Option.some(8))
    assert.deepStrictEqual(checkersOverride('32'), Option.some(32))
  })

  it('answers none when no override is set, so the caller falls back to the default of four', () => {
    assert.deepStrictEqual(checkersOverride(undefined), Option.none())
    assert.deepStrictEqual(checkersOverride(''), Option.none())
    assert.deepStrictEqual(checkersOverride('   '), Option.none())
  })

  it('answers none for a count tsrs would reject, so the caller can report it instead of ignoring it', () => {
    for (const raw of ['0', '33', '-2', '1.5', 'four', '4x']) assert.deepStrictEqual(checkersOverride(raw), Option.none(), raw)
  })
})
