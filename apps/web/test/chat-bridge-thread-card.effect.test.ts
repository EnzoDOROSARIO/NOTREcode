// @vitest-environment happy-dom
import { Subscription } from '@effect/ui'
import { HtmlScene } from '@effect/ui/html/testing'
import { Locator } from '@effect/ui/testing'
import { describe, it } from '@effect/vitest'
import { Decide, Message, Mount, ThreadCardNoDeps } from '@notrecode/chat-bridge/ui/thread-card'
import { Effect } from 'effect'

const offer = { pause: null, offer: { through: '42', count: 2 } }
const card = Locator.attr('data-chat-bridge')

describe('Discord bridge thread card', () => {
  it.effect('shows who paused the thread and replaces the row with the next catch-up offer', () =>
    Effect.gen(function* () {
      const scene = yield* HtmlScene.make(ThreadCardNoDeps, {})
      scene.resolve(Mount, Message.Mounted({ thread: 'thread-1' }))
      const state = Subscription.keyOf('bridge-state', 'thread-1')
      scene.subscription(state, Message.Loaded({ state: { pause: { scope: 'all', target: null, pausedBy: 'owner', pausedAt: 0, until: null }, offer: null } }))
      scene.expect(card).toHaveText('⏸ Discord answers paused by owner')
      scene.subscription(state, Message.Loaded({ state: offer }))
      scene.expect(card).toHaveText(/2 Discord messages to catch up on/u)
      scene.click(Locator.attr('data-chat-action', 'dismiss')).expectExact(Decide.make({ thread: 'thread-1', through: '42', action: 'dismiss' }))
      scene
        .resolve(Decide, Message.Decided({ through: '42' }))
        .expect(card)
        .toBeAbsent()
    }),
  )

  it.effect('routes Run through the typed decision and preserves the offer on refusal', () =>
    Effect.gen(function* () {
      const scene = yield* HtmlScene.make(ThreadCardNoDeps, {})
      scene.resolve(Mount, Message.Mounted({ thread: 'thread-2' }))
      scene.subscription(Subscription.keyOf('bridge-state', 'thread-2'), Message.Loaded({ state: offer }))
      scene.click(Locator.attr('data-chat-action', 'run')).expectExact(Decide.make({ thread: 'thread-2', through: '42', action: 'run' }))
      scene.resolve(Decide, Message.Failed({ message: 'Check Runs before retrying' }))
      scene.expect(Locator.attr('role', 'alert')).toHaveText('Check Runs before retrying')
    }),
  )
})
