import { assert, describe, it } from '@effect/vitest'
import { contribute } from '@notrecode/kernel/contribution'
import { makeKernel } from '@notrecode/kernel/kernel'
import { Kernel } from '@notrecode/kernel/kernel-service'
import { definePlugin } from '@notrecode/kernel/plugin'
import { type NotificationEvent, notifyPublish, PublishReceipt } from '@notrecode/runtime-contracts/notifications'
import { Effect } from 'effect'
import { type DropNotice, dropNotificationKinds, dropReceivedDedupeKey, dropReceivedKind, publishDropNotice } from '../src/notification.ts'

const notice: DropNotice = {
  participant: { id: 'bob' },
  title: 'root sent you a text',
  body: 'from the build',
  url: '/?drop=drop-1',
  thread: 'thread-1',
  drop: 'drop-1',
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

describe('drop.received notification', () => {
  it.effect('publishes one info event to the recipient, with the drop as its subject and its url', () =>
    Effect.gen(function* () {
      const accepted: Array<NotificationEvent> = []
      const kernel = yield* makeKernel([receiver(accepted)])
      const receipt = yield* publishDropNotice(notice).pipe(Effect.provideService(Kernel, kernel))
      assert.deepStrictEqual(receipt, PublishReceipt.make({ _tag: 'Accepted' }))
      const [event] = accepted
      if (event === undefined) return yield* Effect.die('no event')
      assert.deepStrictEqual(event.audience, { _tag: 'Participant', participant: 'bob' })
      assert.strictEqual(event.kind, 'drop.received')
      assert.strictEqual(event.producer, 'drop')
      assert.strictEqual(event.severity, 'info')
      assert.deepStrictEqual(event.subject, { kind: 'drop', id: notice.drop, thread: 'thread-1' })
      assert.deepStrictEqual(event.payload, { dropId: notice.drop })
      assert.strictEqual(event.url, notice.url)
      assert.strictEqual(event.dedupeKey, dropReceivedDedupeKey(notice.drop))
      assert.strictEqual(event.title, notice.title)
      assert.strictEqual(event.body, notice.body)
      // One drop is one notice: publishing it again repeats the same key, so a center keeps one row.
      yield* publishDropNotice(notice).pipe(Effect.provideService(Kernel, kernel))
      assert.deepStrictEqual(
        accepted.map(event => [event.eventId, event.dedupeKey]),
        [
          [dropReceivedDedupeKey(notice.drop), dropReceivedDedupeKey(notice.drop)],
          [dropReceivedDedupeKey(notice.drop), dropReceivedDedupeKey(notice.drop)],
        ],
      )
    }),
  )

  it.effect('with no center, publishing is a cheap no-op instead of a dependency', () =>
    Effect.gen(function* () {
      const kernel = yield* makeKernel([])
      assert.deepStrictEqual(yield* publishDropNotice(notice).pipe(Effect.provideService(Kernel, kernel)), PublishReceipt.make({ _tag: 'NoAdapter' }))
      assert.strictEqual(dropReceivedKind.severity, 'info')
      assert.lengthOf(dropNotificationKinds, 1)
    }),
  )
})
