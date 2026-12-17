import { assert, describe, it } from '@effect/vitest'
import { ComposerHeight } from '../src/ui/composer-height.ts'

/**
 * Owner 2026-12-17: a long prompt made the composer tall and nothing made it shorter. A drag of its top edge sets the
 * field's ceiling, kept between one line and four fifths of the window.
 */
describe('the composer height a drag sets', () => {
  it('keeps one line at least, so a drag down never hides the field', () => {
    assert.strictEqual(ComposerHeight.clamp({ height: 10, viewport: 900 }), 44)
  })

  it('keeps a strip of the conversation in sight at most', () => {
    assert.strictEqual(ComposerHeight.clamp({ height: 2_000, viewport: 900 }), 720)
  })

  it('takes a height in between as dragged, in whole pixels', () => {
    assert.strictEqual(ComposerHeight.clamp({ height: 180.6, viewport: 900 }), 181)
  })
})
