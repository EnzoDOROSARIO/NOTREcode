// @vitest-environment happy-dom
import { Subscription } from '@effect/ui'
import { HtmlScene } from '@effect/ui/html/testing'
import { Locator } from '@effect/ui/testing'
import { describe, it } from '@effect/vitest'
import { Effect } from 'effect'
import { BellMessage, Configure, InboxBellNoDeps, rememberCounts } from '@notrecode/inbox/ui/bell'

/**
 * Owner r70 #3: the bell's pill came 1–2 s after the bell, once `inbox.counts` answered. The bell draws the counts this
 * device last saw with its first frame, and the answer replaces them, for this load and the next. The pill draws the
 * number the server names (`badge`, `inbox.badge`), with the tabs it counts.
 */
describe('the bell’s first frame', () => {
  const countsRead = Subscription.keyOf('inbox-counts', 0)
  const countsKey = 'notrecode.inbox.bell-counts'
  const counted = { unread: 3, forYou: 2, needsAction: 0, agents: 1, badge: 2, badgeTabs: ['for-you', 'needs-action'] as const }

  it.effect('wears the last counts before inbox.counts answers, then the answer, which the next load starts from', () =>
    Effect.gen(function* () {
      globalThis.localStorage.setItem(
        countsKey,
        JSON.stringify({ unread: 40, forYou: 30, needsAction: 1, agents: 9, badge: 31, badgeTabs: ['for-you', 'needs-action'] }),
      )
      const s = yield* HtmlScene.make(InboxBellNoDeps, {})
      s.resolve(Configure, BellMessage.Configured({ compact: true }))
        .expect(Locator.attr('data-badge', 'open-notifications'))
        .toHaveText('31')
        .subscription(countsRead, BellMessage.Counted({ ...counted, badgeTabs: [...counted.badgeTabs] }))
        .expect(Locator.attr('data-badge', 'open-notifications'))
        .toHaveText('2')
      // The counts' read keeps each answer it reads for the next load.
      yield* rememberCounts({ ...counted, badgeTabs: [...counted.badgeTabs] })
      const next = yield* HtmlScene.make(InboxBellNoDeps, {})
      next
        .resolve(Configure, BellMessage.Configured({ compact: true }))
        .expect(Locator.attr('data-badge', 'open-notifications'))
        .toHaveText('2')
        .subscription(countsRead, BellMessage.Counted({ ...counted, badgeTabs: [...counted.badgeTabs] }))
      globalThis.localStorage.removeItem(countsKey)
    }),
  )

  // Owner 2026-12-22: the pill stopped counting the agents' runs, so a count a device stored before that change carries
  // the old rule's 123: it must not flash 99+ for the first frame once after the update.
  it.effect('draws no pill from a count stored before `inbox.badge`, and the first answer gives the new number', () =>
    Effect.gen(function* () {
      globalThis.localStorage.setItem(countsKey, JSON.stringify({ unread: 123, forYou: 0, needsAction: 0, agents: 123 }))
      const s = yield* HtmlScene.make(InboxBellNoDeps, {})
      s.resolve(Configure, BellMessage.Configured({ compact: true }))
        .expect(Locator.attr('data-badge', 'open-notifications'))
        .toBeAbsent()
        .subscription(
          countsRead,
          BellMessage.Counted({ unread: 123, forYou: 0, needsAction: 0, agents: 123, badge: 0, badgeTabs: ['for-you', 'needs-action'] }),
        )
        .expect(Locator.attr('data-badge', 'open-notifications'))
        .toBeAbsent()
      globalThis.localStorage.removeItem(countsKey)
    }),
  )
})
