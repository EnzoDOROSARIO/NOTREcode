// @vitest-environment happy-dom
import { Component } from '@effect/ui'
import { HtmlLocator, HtmlPlay, HtmlScene } from '@effect/ui/html/testing'
import { Locator, TestHost } from '@effect/ui/testing'
import { assert, describe, it } from '@effect/vitest'
import { type ReviewSummary, reviewsList } from '@maocode/reviews/contracts'
import { LoadPendingReviews, PendingReviewsEvents, PendingReviewsMessage, PendingReviewsNoDeps } from '@maocode/reviews/ui/pending'
import type { TransportClient } from '@maocode/transport/client'
import { KernelClient } from '@maocode/web-plugin/client'
import { Effect, Option, Schema, Stream } from 'effect'

/**
 * The pending-reviews panel (`plans/work/plugin-ui.md` §4, row G `reviews`): every review waiting for a decision, with
 * the thread it reviews and how long it has waited, and Enter (or a click) opening that thread's Review panel. The
 * panel lists and navigates only: accept, request changes and reject stay in the Review panel and stay human-only.
 *
 * The read is `reviews.list { status: 'pending' }`, so a decided review is never a row here; the fake connection below
 * answers a query that names a status the way the store does, which is what makes the two-pending-one-decided fixture
 * a two-row view. Its ages are drawn from the clock reading the answer carries, so nothing here reads the real clock.
 */

const now = 1_766_000_000_000
const hour = 3_600_000

const waiting = (id: string, over: Partial<ReviewSummary> = {}): ReviewSummary => ({
  id,
  runId: `run-${id}`,
  threadId: `thread-${id}`,
  agent: 'coder',
  mode: 'human',
  status: 'pending',
  round: 1,
  createdAt: now - 2 * hour,
  files: 3,
  comments: 1,
  ...over,
})

/** Two reviews waiting for a person, one already decided. */
const pending = [waiting('rv-1'), waiting('rv-2', { createdAt: now - 26 * hour, files: 1 })]
const decided = waiting('rv-3', { status: 'accepted' })

const row = (id: string) => Locator.attr('data-review', id)
const openRow = (id: string) => Locator.attr('data-review-open', id)

const reviewOf = (threadId: string) => PendingReviewsEvents.OpenPanel({ kind: 'review', params: { threadId } })

/** The part of `reviews.list`'s input this page sends: a status to keep, and how many rows it asks for. */
const AskedInput = Schema.Struct({ status: Schema.optionalKey(Schema.String), limit: Schema.optionalKey(Schema.Int) })

/**
 * The page's connection, as a stand-in: it records each call and answers from `all`, keeping the rows whose status the
 * query names, as `reviews.list` does — so a panel that forgot `status: 'pending'` would draw the decided review too.
 * The answer decodes through the operation's own output Schema, so a fixture that drifted from the contract fails here.
 */
const connection = (all: ReadonlyArray<ReviewSummary>) => {
  const calls: Array<{ readonly operation: string; readonly input: unknown }> = []
  const kept = (asked: typeof AskedInput.Type): ReadonlyArray<ReviewSummary> =>
    asked.status === undefined ? all : all.filter(review => review.status === asked.status)
  const client: TransportClient = {
    participant: { id: 'alice', kind: 'human' },
    invoke: (operation, input) => {
      calls.push({ operation: operation.id, input })
      const asked = Schema.decodeUnknownOption(AskedInput)(input)
      return Schema.decodeUnknownEffect(operation.output)(Option.getOrElse(Option.map(asked, kept), () => all)).pipe(Effect.orDie)
    },
    invokeById: (operation, input) =>
      operation === reviewsList.id
        ? Schema.decodeUnknownEffect(reviewsList.output)(Option.getOrElse(Option.map(Schema.decodeUnknownOption(AskedInput)(input), kept), () => all)).pipe(
            Effect.orDie,
          )
        : Effect.die(new Error(`${operation} is not a call this panel makes`)),
    stream: () => Stream.empty,
    generations: Stream.empty,
    status: Stream.empty,
    nextAttempt: Stream.empty,
    retryNow: Effect.void,
    protocol: Effect.succeed(2),
    backlog: Effect.succeed({ streams: 0, queued: 0 }),
  }
  return { client, calls }
}

describe('Pending reviews on Effect UI', () => {
  it.effect('scene: a row names its thread, its agent and how long it has waited, and Enter opens that thread’s Review panel', () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(PendingReviewsNoDeps, {})
      s.resolve(LoadPendingReviews, PendingReviewsMessage.Loaded({ rows: [...pending], now }))
        .expect(Locator.attr('data-panel-title'))
        .toHaveText('Pending reviews')
        .expect(Locator.attr('data-panel-count', '2'))
        .toExist()
        .expect(Locator.text('thread-rv-1'))
        .toExist()
        .expect(Locator.text('coder · human · 3 files · waiting 2 h'))
        .toExist()
        .expect(Locator.text('waiting 1 d'))
        .toExist()
        .keydown(openRow('rv-2'), 'Enter')
        .emitted(reviewOf('thread-rv-2'))
        .click(openRow('rv-1'))
        .emitted(reviewOf('thread-rv-1'))
    }),
  )

  it.effect('scene: two pending reviews and one already decided make two rows, because the read asks for pending ones only', () =>
    Effect.gen(function* () {
      const answered = connection([...pending, decided])
      const component = PendingReviewsNoDeps.pipe(Component.provide(LoadPendingReviews.layer))
      const play = yield* HtmlPlay.make(component, {}).pipe(Effect.provide(TestHost.layer()), Effect.provideService(KernelClient, answered.client))
      yield* play.expect(Locator.attr('data-panel-count', '2')).toExist()
      yield* play.expect(row('rv-1')).toExist()
      yield* play.expect(row('rv-2')).toExist()
      yield* play.expect(row('rv-3')).toBeAbsent()
      assert.deepStrictEqual(
        answered.calls.filter(call => call.operation === reviewsList.id),
        [{ operation: reviewsList.id, input: { status: 'pending', limit: 50 } }],
        'one read, for the pending reviews',
      )
    }),
  )

  it.effect('scene: with nothing waiting it says what opens a review, and claims no count', () =>
    Effect.gen(function* () {
      const answered = connection([decided])
      const component = PendingReviewsNoDeps.pipe(Component.provide(LoadPendingReviews.layer))
      const play = yield* HtmlPlay.make(component, {}).pipe(Effect.provide(TestHost.layer()), Effect.provideService(KernelClient, answered.client))
      yield* play
        .expect(Locator.attr('data-review-empty'))
        .toHaveText(
          /No review is waiting for a decision\..*A run held for review lands here \(`reviews\.mode`\); `mao review list --all` shows the decided ones\./,
        )
      yield* play.expect(row('rv-3')).toBeAbsent()
      yield* play.expect(Locator.attr('data-panel-count')).toBeAbsent()
    }),
  )

  it.effect('scene: a failed read shows why as an alert, and no empty state claims nothing is waiting', () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(PendingReviewsNoDeps, {})
      s.resolve(LoadPendingReviews, PendingReviewsMessage.Failed({ message: 'ReviewsFailure: reading the reviews failed — check `mao doctor`.' }))
        .expect(HtmlLocator.role('alert'))
        .toHaveText('ReviewsFailure: reading the reviews failed — check `mao doctor`.')
        .expect(Locator.attr('data-review-empty'))
        .toBeAbsent()
        .expect(Locator.attr('data-panel-count'))
        .toBeAbsent()
    }),
  )
})
