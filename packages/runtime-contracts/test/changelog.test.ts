import { assert, describe, it } from '@effect/vitest'
import { Changelog } from '../src/changelog.ts'

describe('changelog', () => {
  it('reads a wrapped sentence whole, up to a blank line or the next trailer', () => {
    assert.deepStrictEqual(Changelog.of('feat: a\n\nChangelog: One goes\n  on here.\nWork-Done: x1\nChangelog: Two.\n\nNot this.'), {
      _tag: 'Lines',
      lines: ['One goes on here.', 'Two.'],
    })
    assert.deepStrictEqual(Changelog.of('fix: a\n\nChangelog: none'), { _tag: 'None' })
    assert.deepStrictEqual(Changelog.of('fix: a'), { _tag: 'Missing' })
  })

  it('ends and starts every line the same way', () => {
    assert.deepStrictEqual(['a turn ends', 'Done.', 'jj works', 'See `x`', 'Why?'].map(Changelog.sentence), [
      'A turn ends.',
      'Done.',
      'jj works.',
      'See `x`.',
      'Why?',
    ])
  })

  it('names the area from the first scope of a title', () => {
    assert.strictEqual(Changelog.area('fix(agent-loop, web): stop'), 'Agent loop')
    assert.strictEqual(Changelog.area('feat(ai-accounts)!: add'), 'AI accounts')
    assert.isUndefined(Changelog.area('fix: stop'))
  })
})
