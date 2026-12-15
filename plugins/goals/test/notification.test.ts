import { assert, describe, it } from '@effect/vitest'
import { contribute } from '@notrecode/kernel/contribution'
import { makeKernel } from '@notrecode/kernel/kernel'
import { Kernel } from '@notrecode/kernel/kernel-service'
import { definePlugin } from '@notrecode/kernel/plugin'
import { type NotificationEvent, notifyPublish, PublishReceipt } from '@notrecode/runtime-contracts/notifications'
import { Effect } from 'effect'
import { goalStoppedDedupeKey, goalStoppedKind, publishStoppedGoal } from '../src/notification.ts'

const goal = {
  participant: 'alice',
  goalId: 'goal-1',
  threadId: 'thread-1',
  phase: 'paused' as const,
  reason: 'round-limit',
  revision: 7,
  title: 'Goal paused: round-limit',
  body: 'Ship the login form\n\nThe goal used all 20 rounds.\n\nExtend it with `notre goals extend goal-1 --rounds 5 --justification "…"`, or complete it.',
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

describe('goals.stopped notification', () => {
  it.effect('publishes one failed event to the person the goal works for, with the goal and thread as its subject', () =>
    Effect.gen(function* () {
      const accepted: Array<NotificationEvent> = []
      const kernel = yield* makeKernel([receiver(accepted)])
      const receipt = yield* publishStoppedGoal(goal).pipe(Effect.provideService(Kernel, kernel))
      assert.deepStrictEqual(receipt, PublishReceipt.make({ _tag: 'Accepted' }))
      const [event] = accepted
      if (event === undefined) return yield* Effect.die('no event')
      assert.deepStrictEqual(event.audience, { _tag: 'Participant', participant: 'alice' })
      assert.strictEqual(event.kind, 'goals.stopped')
      assert.strictEqual(event.producer, 'goals')
      assert.strictEqual(event.severity, 'failed')
      assert.deepStrictEqual(event.subject, { kind: 'goal', id: goal.goalId, thread: goal.threadId })
      assert.deepStrictEqual(event.payload, { goalId: goal.goalId, phase: 'paused', reason: 'round-limit' })
      assert.strictEqual(event.dedupeKey, goalStoppedDedupeKey(goal.goalId))
      assert.strictEqual(event.sourceRevision, goal.revision)
      assert.strictEqual(event.title, goal.title)
      assert.strictEqual(event.body, goal.body)
      // One goal is one row: a later stop of the same goal is a new occurrence, not another row.
      const again = yield* publishStoppedGoal({ ...goal, phase: 'blocked', reason: 'reported', revision: 9 }).pipe(Effect.provideService(Kernel, kernel))
      assert.deepStrictEqual(again, PublishReceipt.make({ _tag: 'Accepted' }))
      assert.deepStrictEqual(
        accepted.map(event => [event.eventId, event.dedupeKey]),
        [
          [`${goalStoppedDedupeKey(goal.goalId)}:7`, goalStoppedDedupeKey(goal.goalId)],
          [`${goalStoppedDedupeKey(goal.goalId)}:9`, goalStoppedDedupeKey(goal.goalId)],
        ],
      )
    }),
  )

  it.effect('with no center, publishing is a cheap no-op instead of a dependency', () =>
    Effect.gen(function* () {
      const kernel = yield* makeKernel([])
      assert.deepStrictEqual(yield* publishStoppedGoal(goal).pipe(Effect.provideService(Kernel, kernel)), PublishReceipt.make({ _tag: 'NoAdapter' }))
      assert.strictEqual(goalStoppedKind.severity, 'failed')
    }),
  )
})
