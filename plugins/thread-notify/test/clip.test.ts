import { assert, describe, it } from '@effect/vitest'
import { WatchModel } from '../src/watch-model.ts'

/** Half of a surrogate pair: a notice that cut inside an emoji would carry one of these before its ellipsis. */
const isLoneSurrogate = (codePoint: number | undefined) => codePoint !== undefined && codePoint >= 0xd800 && codePoint <= 0xdfff

const loneSurrogatesOf = (text: string) => Array.from(text).filter(each => isLoneSurrogate(each.codePointAt(0)))

describe('thread-notify clip', () => {
  it('counts and cuts whole code points, so a notice never ends in half an emoji', () => {
    const clipped = WatchModel.clip('a😀😀😀', 3)
    assert.strictEqual(clipped, 'a😀…')
    assert.deepStrictEqual(loneSurrogatesOf(clipped), [], 'the clipped quote holds no lone surrogate')
  })

  it('counts the limit in code points rather than UTF-16 code units', () => {
    // Two code points, four code units: an emoji is not two characters to a reader.
    assert.strictEqual(WatchModel.clip('😀😀', 2), '😀😀')
    assert.strictEqual(Array.from(WatchModel.clip('😀😀😀', 2)).length, 2)
    assert.strictEqual(WatchModel.clip('😀😀😀', 2), '😀…')
  })

  it('keeps the current results for ASCII and for collapsed whitespace', () => {
    assert.strictEqual(WatchModel.clip('x'.repeat(80), 20), `${'x'.repeat(19)}…`)
    assert.strictEqual(WatchModel.clip('short', 20), 'short')
    assert.strictEqual(WatchModel.clip('  a \n\t b  ', 20), 'a b')
    assert.strictEqual(WatchModel.clip(' a😀  b ', 3), 'a😀…')
  })
})
