import { HtmlScene } from '@effect/ui/html/testing'
import { Locator } from '@effect/ui/testing'
import { assert, describe, it } from '@effect/vitest'
import { Effect } from 'effect'
import Island, { InboxMessage, Load, NotificationInboxEvents, NotificationInboxNoDeps } from '../src/ui/notifications.ts'
import { notificationsPanel } from '../src/ui-metadata.ts'

/**
 * The Notifications panel is the inbox plugin's own view (audit finding 3): the bell opens it as `notification-inbox`,
 * a panel kind this plugin contributes from its `./ui/notifications` island, so the page carries none of it while the
 * inbox is off.
 */

const empty = Locator.attr('id', 'inbox-empty')
const retry = Locator.attr('data-part', 'retry')

describe('the Notifications panel', () => {
  it('is the inbox plugin’s panel kind, drawn by its own island, counting the unread notices', () => {
    assert.deepInclude(notificationsPanel, { plugin: 'inbox', id: 'notification-inbox', multiple: false })
    assert.deepStrictEqual(notificationsPanel.source, { _tag: 'Island', module: '@maocode/inbox/ui/notifications' })
    assert.deepStrictEqual(notificationsPanel.badge, { operation: 'inbox.counts', field: 'unread', watch: 'inbox.watch' })
    assert.strictEqual(Island.events, NotificationInboxEvents)
  })

  // Writing-plugins rule 7: two panels of the kind (two windows) keep their own read and their own failure.
  it.effect('two panels keep their own state: a failed read in one leaves the other empty', () =>
    Effect.gen(function* () {
      const first = yield* HtmlScene.make(NotificationInboxNoDeps, {})
      const second = yield* HtmlScene.make(NotificationInboxNoDeps, {})
      first.resolve(Load, InboxMessage.LoadFailed({ message: 'The inbox could not be read.' }))
      second.resolve(Load, InboxMessage.Loaded({ items: [] }))
      first.expect(retry).toExist().expect(empty).toBeAbsent()
      second.expect(empty).toExist().expect(retry).toBeAbsent()
    }),
  )
})
