// @vitest-environment happy-dom
import { HtmlScene } from '@effect/ui/html/testing'
import { Locator } from '@effect/ui/testing'
import { assert, describe, it } from '@effect/vitest'
import { Effect } from 'effect'
import type { Invite } from '../src/contracts.ts'
import { AskShareChange, LoadShare, RunShareChange, ShareMessage, shareComponent } from '../src/ui/share.ts'
import { shareButton } from '../src/ui-metadata.ts'

/**
 * The thread header's Share (multiplayer M8, §8.6): Google Docs' share dialog. Who has access, with the role their rights
 * add up to, each with Remove behind a confirmation; each invitation's guests with Remove or Revoke, which ends their
 * browser sessions. Only a person who may manage the thread sees it.
 */

const invite = (id: string, over: Partial<Invite> = {}): Invite => ({
  id,
  thread: 't1',
  role: 'commenter',
  target: 'person',
  name: 'Lee',
  rights: ['read', 'comment'],
  createdBy: 'local',
  createdAt: 1_000,
  expiresAt: 1_796_490_000_000,
  maxUses: 1,
  uses: 1,
  revokedAt: null,
  status: 'joined',
  joined: [{ participant: `guest:${id}:1`, name: 'Lee', at: 2_000 }],
  ...over,
})

const access = (rights: ReadonlyArray<'read' | 'comment' | 'queue' | 'steer' | 'approve' | 'manage'>) => ({
  thread: 't1',
  org: null,
  visibility: 'shared' as const,
  approvals: 'by-role' as const,
  createdBy: 'local',
  rights: [...rights],
  enforced: true,
  grants: [
    { participant: 'bea', rights: ['read' as const, 'queue' as const, 'steer' as const], grantedBy: 'local', at: 1 },
    { participant: 'guest:inv_lee:*', rights: ['read' as const, 'comment' as const], grantedBy: 'local', at: 2 },
  ],
})

const open = Locator.attr('data-share', 'open')

describe('Share', () => {
  it('sits in the thread header, kept on a phone', () => {
    assert.strictEqual(shareButton.slot, 'thread.header.actions')
    assert.isTrue(shareButton.pinned)
  })

  it.effect('draws nothing for a person who may not manage the thread', () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(shareComponent, {})
      s.expectHas(LoadShare.make())
      s.resolve(LoadShare, ShareMessage.Loaded({ threadId: 't1', access: access(['read', 'comment']), invites: [], names: {} }))
      s.expect(open).toBeAbsent()
    }),
  )

  it.effect('lists the owner, people with their role and the guests; Remove asks, then ends the guest’s access', () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(shareComponent, {})
      s.resolve(
        LoadShare,
        ShareMessage.Loaded({
          threadId: 't1',
          access: access(['read', 'comment', 'queue', 'steer', 'approve', 'manage']),
          invites: [invite('inv_lee'), invite('inv_old', { status: 'revoked', revokedAt: 3_000 })],
          names: { local: 'Sam', bea: 'Bea' },
        }),
      )
      s.click(open)
      s.expect(Locator.attr('data-share', 'sheet')).toHaveAttribute('role', 'dialog')
      s.expect(Locator.attr('data-share-person', 'local')).toHaveText(/^Sam\s*Owner$/)
      s.expect(Locator.attr('data-share-person', 'bea')).toHaveText(/^Bea\s*Member/)
      s.expect(Locator.attr('data-share-invite', 'inv_lee')).toHaveText(/Lee/)
      s.expect(Locator.attr('data-share-invite', 'inv_lee')).toHaveText(/Commenter/)
      s.expect(Locator.attr('data-share-invite', 'inv_old')).toBeAbsent()
      s.expect(Locator.attr('data-share-person', 'guest:inv_lee:*')).toBeAbsent()

      s.click(Locator.inside(Locator.attr('data-share-invite', 'inv_lee'), Locator.attr('data-share', 'remove')))
      s.expectHas(AskShareChange.make({ change: { _tag: 'Revoke', thread: 't1', id: 'inv_lee', label: 'Lee' } }))
      s.resolve(AskShareChange, ShareMessage.Confirmed({ change: { _tag: 'Revoke', thread: 't1', id: 'inv_lee', label: 'Lee' } }))
      s.expectHas(RunShareChange.make({ change: { _tag: 'Revoke', thread: 't1', id: 'inv_lee', label: 'Lee' } }))
      s.resolve(RunShareChange, ShareMessage.Changed({ notice: 'Removed Lee.' }))
      s.expectHas(LoadShare.make())
      s.expect(Locator.attr('data-share', 'notice')).toHaveText('Removed Lee.')
      s.resolve(LoadShare, ShareMessage.Loaded({ threadId: 't1', access: access(['read', 'manage']), invites: [], names: { local: 'Sam', bea: 'Bea' } }))
      s.expect(Locator.attr('data-share-invite', 'inv_lee')).toBeAbsent()
      s.expect(Locator.attr('data-share', 'no-invites')).toHaveText('No invitation yet')

      s.click(Locator.inside(Locator.attr('data-share-person', 'bea'), Locator.attr('data-share', 'remove')))
      s.expectHas(AskShareChange.make({ change: { _tag: 'Unshare', thread: 't1', participant: 'bea', label: 'Bea' } }))
      s.resolve(AskShareChange, ShareMessage.Cancelled())
      s.expect(Locator.attr('data-share-person', 'bea')).toHaveCount(1)
    }),
  )
})
