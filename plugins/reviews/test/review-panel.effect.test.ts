import { HtmlLocator, HtmlScene } from '@effect/ui/html/testing'
import { assert, describe, it } from '@effect/vitest'
import { Effect } from 'effect'
import Island, { Review, ReviewNoDeps, ReviewMessage, LoadThreadDiff } from '../src/ui/review.ts'
import { reviewPanel } from '../src/ui-metadata.ts'

/**
 * Review is the reviews plugin's own panel kind (audit finding 3): one per thread, read from the panel's `threadId`, contributed
 * from its `./ui/review` island under the id layouts and links already name, so the page carries none of it.
 */

describe('Review is the reviews plugin’s panel', () => {
  it('is a per-thread panel kind drawn by the plugin’s island', () => {
    assert.deepInclude(reviewPanel, { plugin: 'reviews', id: 'review', multiple: true })
    assert.deepStrictEqual(reviewPanel.params, ['threadId'])
    assert.deepStrictEqual(reviewPanel.source, { _tag: 'Island', module: '@maocode/reviews/ui/review' })
    assert.strictEqual(Island.component, Review)
  })

  // Writing-plugins rule 7: two panels of the kind (two threads) keep their own read and their own failure.
  it.effect('two panels keep their own state: a failed read in one leaves the other’s answer alone', () =>
    Effect.gen(function* () {
      const first = yield* HtmlScene.make(ReviewNoDeps, {})
      const second = yield* HtmlScene.make(ReviewNoDeps, {})
      first.resolve(LoadThreadDiff, ReviewMessage.Failed({ message: 'boom' }))
      second.resolve(
        LoadThreadDiff,
        ReviewMessage.Loaded({
          diff: {
            threadId: 't2',
            base: '',
            source: 'none',
            files: [],
            stats: { files: 0, additions: 0, deletions: 0, binary: 0 },
            repos: [],
            comments: [],
            truncated: false,
            note: '',
          },
        }),
      )
      first.expect(HtmlLocator.role('alert')).toExist()
      second.expect(HtmlLocator.role('alert')).toBeAbsent()
    }),
  )
})
