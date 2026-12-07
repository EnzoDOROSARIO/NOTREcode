import { assert, describe, it } from '@effect/vitest'
import { wordDiff } from '../src/ui/word-diff.ts'

describe('the Review tab’s word highlight', () => {
  it('marks only the words one side has, and keeps the shared ones plain', () => {
    const { before, after } = wordDiff('Always run the whole test suite before every commit.', 'Run the focused tests before a commit.')
    assert.deepStrictEqual(
      before.filter(run => run.changed).map(run => run.text.trim()),
      ['Always run', 'whole test suite', 'every'],
    )
    assert.deepStrictEqual(
      after.filter(run => run.changed).map(run => run.text.trim()),
      ['Run', 'focused tests', 'a'],
    )
    assert.strictEqual(before.map(run => run.text).join(''), 'Always run the whole test suite before every commit.', 'the runs rebuild the line')
  })

  it('draws a line too long to compare whole and unmarked', () => {
    const long = 'word '.repeat(600)
    const { before } = wordDiff(long, `${long} more`)
    assert.deepStrictEqual(before, [{ text: long, changed: false }])
  })
})
