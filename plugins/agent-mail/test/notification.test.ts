import { assert, describe, it } from '@effect/vitest'
import { contribute } from '@notrecode/kernel/contribution'
import { makeKernel } from '@notrecode/kernel/kernel'
import { Kernel } from '@notrecode/kernel/kernel-service'
import { definePlugin } from '@notrecode/kernel/plugin'
import { type NotificationEvent, notifyPublish, PublishReceipt } from '@notrecode/runtime-contracts/notifications'
import { Effect } from 'effect'
import { mailNotificationKinds, mailReceivedDedupeKey, mailReceivedKind, publishReceivedMail, type ReceivedMail } from '../src/notification.ts'

const mail: ReceivedMail = {
  participant: 'alice',
  mailId: 'mail-1',
  from: 'agent:beta',
  replyTo: null,
  thread: 'thread-1',
  title: 'Message from agent:beta',
  body: 'FYI: deploy done.',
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

describe('mail.received notification', () => {
  it.effect('publishes one event per message to the person, with the mail as its subject and the sender who asks for a reply', () =>
    Effect.gen(function* () {
      const accepted: Array<NotificationEvent> = []
      const kernel = yield* makeKernel([receiver(accepted)])
      const receipt = yield* publishReceivedMail(mail).pipe(Effect.provideService(Kernel, kernel))
      assert.deepStrictEqual(receipt, PublishReceipt.make({ _tag: 'Accepted' }))
      const [event] = accepted
      if (event === undefined) return yield* Effect.die('no event')
      assert.deepStrictEqual(event.audience, { _tag: 'Participant', participant: 'alice' })
      assert.strictEqual(event.kind, 'mail.received')
      assert.strictEqual(event.producer, 'agent-mail')
      assert.strictEqual(event.severity, 'info')
      assert.deepStrictEqual(event.subject, { kind: 'mail', id: mail.mailId, thread: 'thread-1' })
      assert.deepStrictEqual(event.payload, { mailId: mail.mailId, from: mail.from })
      assert.strictEqual(event.dedupeKey, mailReceivedDedupeKey(mail.mailId))
      assert.strictEqual(event.title, mail.title)
      assert.strictEqual(event.body, mail.body)
      // A reply names its own message in the payload, so a surface can answer without the mailbox.
      yield* publishReceivedMail({ ...mail, mailId: 'mail-2', replyTo: 'mail-1' }).pipe(Effect.provideService(Kernel, kernel))
      assert.deepStrictEqual(accepted[1]?.payload, { mailId: 'mail-2', from: mail.from, replyTo: 'mail-1' })
    }),
  )

  it.effect('with no center, publishing is a cheap no-op instead of a dependency', () =>
    Effect.gen(function* () {
      const kernel = yield* makeKernel([])
      assert.deepStrictEqual(yield* publishReceivedMail(mail).pipe(Effect.provideService(Kernel, kernel)), PublishReceipt.make({ _tag: 'NoAdapter' }))
      assert.strictEqual(mailReceivedKind.severity, 'info')
      assert.lengthOf(mailNotificationKinds, 1)
    }),
  )
})
