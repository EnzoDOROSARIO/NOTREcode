// @vitest-environment happy-dom
import { HtmlScene } from '@effect/ui/html/testing'
import { Locator } from '@effect/ui/testing'
import { describe, it } from '@effect/vitest'
import type { Review } from '@maocode/reviews/contracts'
import { Effect } from 'effect'
import { ReviewCard, ReviewCardEvents, ReviewCardMessage } from '../src/web/views/review-card-component.ts'
import { type ReviewCardFacts, reviewCardChannels } from '../src/web/views/review-card-facts.ts'

/**
 * The review card as an Effect UI component (`plans/work/effect-ui-phase4.md`, 3b.4): the review the thread panel
 * publishes on the tab's channel, drawn, and what the person did reported back. Each case uses a panel of its own.
 */

const review: Review = {
  id: 'review-1',
  runId: 'run-1',
  threadId: 't1',
  agent: 'builder',
  mode: 'human',
  status: 'pending',
  round: 1,
  createdAt: 0,
  decidedAt: null,
  decidedBy: null,
  note: null,
  summary: 'Added the helper.',
  changes: {
    source: 'jj',
    truncated: false,
    files: [
      {
        path: 'src/add.ts',
        oldPath: null,
        status: 'modified',
        additions: 1,
        deletions: 0,
        binary: false,
        hunks: [
          {
            header: '@@ -1 +1,2 @@',
            oldStart: 1,
            oldLines: 1,
            newStart: 1,
            newLines: 2,
            lines: [
              { kind: 'context', text: 'export {}', oldLine: 1, newLine: 1 },
              { kind: 'add', text: 'export const add = 1', oldLine: null, newLine: 2 },
            ],
          },
        ],
      },
    ],
  },
  commands: [{ command: 'pnpm test', isTest: true, exitCode: 0 }],
  comments: [],
  reviewer: null,
  agentVerdict: null,
  integration: null,
}

const facts = (seed: Partial<ReviewCardFacts> = {}): ReviewCardFacts => ({ scope: '', review, draft: null, changes: '', busy: false, error: '', ...seed })

const opened = (panel: string, seed: Partial<ReviewCardFacts> = {}) =>
  Effect.gen(function* () {
    reviewCardChannels.of(panel).publish(facts(seed))
    return yield* HtmlScene.make(ReviewCard, { panel })
  })

describe('the review card draws the review the thread panel publishes', () => {
  it.effect('the diff, the commands and the decision buttons, and each decision reported', () =>
    Effect.gen(function* () {
      const s = yield* opened('rv-decide')
      s.expect(Locator.attr('id', 'review-title')).toHaveText('Review · builder')
      s.expect(Locator.attr('id', 'review-status')).toHaveText('waiting for you')
      s.expect(Locator.attr('data-line', 'src/add.ts:2')).toHaveAttribute('data-kind', 'add')
      s.expect(Locator.attr('id', 'review-changes-send')).toHaveAttribute('disabled', '')
      s.click(Locator.attr('id', 'review-accept')).emitted(ReviewCardEvents.Decided({ decision: 'accept' }))
      s.click(Locator.attr('id', 'review-reject')).emitted(ReviewCardEvents.Decided({ decision: 'reject' }))
    }),
  )

  it.effect('a line number opens a comment, and the typed comment stays ahead of a late draw', () =>
    Effect.gen(function* () {
      const s = yield* opened('rv-comment')
      s.click(Locator.attr('aria-label', 'Comment on src/add.ts:2')).emitted(ReviewCardEvents.OpenedLine({ file: 'src/add.ts', line: 2, side: 'new' }))
      const draft = { file: 'src/add.ts', line: 2, side: 'new' as const, text: '' }
      s.subscription('facts', ReviewCardMessage.Received({ facts: facts({ draft }) }))
      s.type(Locator.attr('id', 'review-comment-draft'), 'a').emitted(ReviewCardEvents.TypedComment({ text: 'a' }))
      s.type(Locator.attr('id', 'review-comment-draft'), 'ab').emitted(ReviewCardEvents.TypedComment({ text: 'ab' }))
      s.subscription('facts', ReviewCardMessage.Received({ facts: facts({ draft: { ...draft, text: 'a' } }) }))
      s.expect(Locator.attr('id', 'review-comment-draft')).toHaveValue('ab')
      s.click(Locator.attr('id', 'review-comment-add')).emitted(ReviewCardEvents.SubmittedComment())
    }),
  )

  it.effect('a decided review names who decided, under another tab’s own ids', () =>
    Effect.gen(function* () {
      const s = yield* opened('rv-other', { scope: 'rv-other', review: { ...review, status: 'accepted', decidedBy: 'ana', decidedAt: 1 } })
      s.expect(Locator.attr('id', 'review-decided--rv-other')).toHaveText('accepted by ana')
      s.expect(Locator.attr('id', 'review-accept--rv-other')).toBeAbsent()
    }),
  )
})
