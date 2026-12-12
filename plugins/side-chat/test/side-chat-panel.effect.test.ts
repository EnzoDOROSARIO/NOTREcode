import { HtmlLocator, HtmlScene } from '@effect/ui/html/testing'
import { assert, describe, it } from '@effect/vitest'
import { Effect } from 'effect'
import Island, { SideChat, SideChatNoDeps, SideChatMessage, LoadSideChat } from '../src/ui/side-chat.ts'
import { sideChatPanel } from '../src/ui-metadata.ts'

/**
 * The side chat is the side-chat plugin's own panel kind (audit finding 3): one per thread, read from the panel's `threadId`, contributed
 * from its `./ui/side-chat` island under the id layouts and links already name, so the page carries none of it.
 */

describe('The side chat is the side-chat plugin’s panel', () => {
  it('is a per-thread panel kind drawn by the plugin’s island', () => {
    assert.deepInclude(sideChatPanel, { plugin: 'side-chat', id: 'side-chat', multiple: true })
    assert.deepStrictEqual(sideChatPanel.params, ['threadId'])
    assert.deepStrictEqual(sideChatPanel.source, { _tag: 'Island', module: '@notrecode/side-chat/ui/side-chat' })
    assert.strictEqual(Island.component, SideChat)
    assert.strictEqual(sideChatPanel.opensIn, 'right')
  })

  // Writing-plugins rule 7: two panels of the kind (two threads) keep their own read and their own failure.
  it.effect('two panels keep their own state: a failed read in one leaves the other’s answer alone', () =>
    Effect.gen(function* () {
      const first = yield* HtmlScene.make(SideChatNoDeps, {})
      const second = yield* HtmlScene.make(SideChatNoDeps, {})
      first.resolve(LoadSideChat, SideChatMessage.Failed({ message: 'boom' }))
      second.resolve(LoadSideChat, SideChatMessage.Loaded({ sideThreadId: 'side-1', messages: [], threadId: 't1' }))
      first.expect(HtmlLocator.role('alert')).toExist()
      second.expect(HtmlLocator.role('alert')).toBeAbsent()
    }),
  )
})
