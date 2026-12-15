import { assert, describe, it } from '@effect/vitest'
import { contribute } from '@notrecode/kernel/contribution'
import { makeKernel } from '@notrecode/kernel/kernel'
import { Kernel } from '@notrecode/kernel/kernel-service'
import { definePlugin } from '@notrecode/kernel/plugin'
import { type NotificationEvent, notifyPublish, notifyResolve, PublishReceipt } from '@notrecode/runtime-contracts/notifications'
import { Effect } from 'effect'
import { ReviewNotices, reviewActions, reviewRequestedKind } from '../src/notification.ts'

/** The human the reviewed run belongs to: the only one the row reaches. */
const alice = 'alice'

const review = {
  participant: alice,
  reviewId: 'review-1',
  threadId: 'thread-1',
  round: 1,
  files: 3,
  title: 'Review: default finished (3 files)',
  body: 'Renamed the login handler and its tests.',
}

/** A receiver that records what it accepts, with no inbox and no database behind it. */
const receiver = (accepted: Array<NotificationEvent>) =>
  definePlugin({
    id: 'notification-receiver-fixture',
    version: '1.0.0',
    operations: [notifyPublish],
    setup: Effect.succeed([
      contribute(notifyPublish).impl({
        name: 'capture',
        run: input =>
          Effect.sync(() => {
            accepted.push(input)
            return PublishReceipt.make({ _tag: 'Accepted' })
          }),
      }),
    ]),
  })

describe('reviews.requested notification', () => {
  it.effect('publishes one ready event for the person who started the run, with the three decisions offered', () =>
    Effect.gen(function* () {
      const accepted: Array<NotificationEvent> = []
      const kernel = yield* makeKernel([receiver(accepted)])
      const receipt = yield* ReviewNotices.publish(review).pipe(Effect.provideService(Kernel, kernel))
      assert.deepStrictEqual(receipt, PublishReceipt.make({ _tag: 'Accepted' }))
      const [event] = accepted
      if (event === undefined) return yield* Effect.die('no event')
      assert.deepStrictEqual(event.audience, { _tag: 'Participant', participant: alice })
      assert.strictEqual(event.kind, 'reviews.requested')
      assert.strictEqual(event.producer, 'reviews')
      assert.strictEqual(event.kindVersion, 1)
      assert.strictEqual(event.severity, 'ready')
      assert.deepStrictEqual(event.subject, { kind: 'review', id: review.reviewId, thread: review.threadId })
      assert.deepStrictEqual(event.payload, { reviewId: review.reviewId, round: 1, files: 3 })
      assert.strictEqual(event.title, review.title)
      assert.strictEqual(event.body, review.body)
      assert.strictEqual(event.dedupeKey, ReviewNotices.dedupeKey(review.reviewId))
      assert.strictEqual(event.sourceRevision, review.round)
      // The decisions are descriptors: each names a review operation with the review's own id fixed.
      assert.deepStrictEqual(
        event.actions.map(action => [action.id, action.operation, action.style, action.fields]),
        [
          ['accept', 'reviews.accept', 'primary', []],
          ['request-changes', 'reviews.requestChanges', 'secondary', ['text']],
          ['reject', 'reviews.reject', 'danger', ['reason']],
        ],
      )
    }),
  )

  it.effect('a second round is a new occurrence, not a replay of the first', () =>
    Effect.gen(function* () {
      const accepted: Array<NotificationEvent> = []
      const kernel = yield* makeKernel([receiver(accepted)])
      const publish = (round: number) => ReviewNotices.publish({ ...review, round }).pipe(Effect.provideService(Kernel, kernel))
      yield* publish(1)
      yield* publish(2)
      assert.deepStrictEqual(
        accepted.map(event => [event.eventId, event.dedupeKey, event.sourceRevision]),
        [
          [`${ReviewNotices.dedupeKey(review.reviewId)}:1`, ReviewNotices.dedupeKey(review.reviewId), 1],
          [`${ReviewNotices.dedupeKey(review.reviewId)}:2`, ReviewNotices.dedupeKey(review.reviewId), 2],
        ],
      )
    }),
  )

  it.effect('with no center, publishing is a cheap no-op instead of a dependency', () =>
    Effect.gen(function* () {
      const kernel = yield* makeKernel([])
      assert.deepStrictEqual(yield* ReviewNotices.publish(review).pipe(Effect.provideService(Kernel, kernel)), PublishReceipt.make({ _tag: 'NoAdapter' }))
    }),
  )

  it.effect('the declared offers and the published actions are the same descriptors', () =>
    Effect.sync(() =>
      assert.deepStrictEqual(
        reviewActions.map(action => action.id),
        (reviewRequestedKind.definition.actions ?? []).map(action => action.descriptor.id),
      ),
    ),
  )

  it.effect('a settled review closes its row as the reviews producer, by the same dedupe key', () =>
    Effect.gen(function* () {
      const resolved: Array<typeof notifyResolve.input.Type> = []
      const center = definePlugin({
        id: 'notification-resolver-fixture',
        version: '1.0.0',
        operations: [notifyResolve],
        setup: Effect.succeed([
          contribute(notifyResolve).impl({
            name: 'capture',
            run: input =>
              Effect.sync(() => {
                resolved.push(input)
                return PublishReceipt.make({ _tag: 'Accepted' })
              }),
          }),
        ]),
      })
      const kernel = yield* makeKernel([center])
      const receipt = yield* ReviewNotices.resolve(review).pipe(Effect.provideService(Kernel, kernel))
      assert.deepStrictEqual(receipt, PublishReceipt.make({ _tag: 'Accepted' }))
      assert.deepStrictEqual(
        resolved.map(input => [input.producer, input.kind, input.dedupeKey, input.sourceRevision, input.resolution]),
        [['reviews', 'reviews.requested', ReviewNotices.dedupeKey(review.reviewId), review.round, 'resolved']],
      )
    }),
  )
})
