import { HtmlLocator, HtmlScene } from '@effect/ui/html/testing'
import { assert, describe, it } from '@effect/vitest'
import { Effect } from 'effect'
import Island, { Invite, InviteNoDeps, InviteMessage, LoadInvites } from '../src/ui/invite.ts'
import { invitePanel } from '../src/ui-metadata.ts'

/**
 * Invite people to this thread is the invites plugin's own panel kind (audit finding 3): one per thread, read from the panel's `threadId`, contributed
 * from its `./ui/invite` island under the id layouts and links already name, so the page carries none of it.
 */

describe('Invite people to this thread is the invites plugin’s panel', () => {
  it('is a per-thread panel kind drawn by the plugin’s island', () => {
    assert.deepInclude(invitePanel, { plugin: 'invites', id: 'invite', multiple: true })
    assert.deepStrictEqual(invitePanel.params, ['threadId'])
    assert.deepStrictEqual(invitePanel.source, { _tag: 'Island', module: '@maocode/invites/ui/invite' })
    assert.strictEqual(Island.component, Invite)
  })

  // Writing-plugins rule 7: two panels of the kind (two threads) keep their own read and their own failure.
  it.effect('two panels keep their own state: a failed read in one leaves the other’s answer alone', () =>
    Effect.gen(function* () {
      const first = yield* HtmlScene.make(InviteNoDeps, {})
      const second = yield* HtmlScene.make(InviteNoDeps, {})
      first.resolve(LoadInvites, InviteMessage.Failed({ threadId: 't1', message: 'boom' }))
      second.resolve(LoadInvites, InviteMessage.Loaded({ threadId: 't2', invites: [] }))
      first.expect(HtmlLocator.role('alert')).toExist()
      second.expect(HtmlLocator.role('alert')).toBeAbsent()
    }),
  )
})
