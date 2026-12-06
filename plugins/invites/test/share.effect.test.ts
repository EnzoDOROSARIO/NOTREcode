// @vitest-environment happy-dom
import { HtmlScene } from '@effect/ui/html/testing'
import { Locator } from '@effect/ui/testing'
import { assert, describe, it } from '@effect/vitest'
import { SelectField, SelectFieldEvents } from '@maocode/web-plugin/select-field'
import { Effect } from 'effect'
import type { Invite } from '../src/contracts.ts'
import { AskShareChange, CopyShareLink, CreateShareInvite, LoadShare, MakeShareQr, RunShareChange, ShareMessage, shareComponent } from '../src/ui/share.ts'
import { shareButton } from '../src/ui-metadata.ts'

/**
 * The thread header's Share (multiplayer M8, rebuilt for owner round 38 on Google Docs', Figma's, Notion's and Linear's
 * share): Copy link on top with who it lets in and their role (one click mints and copies, QR behind a button); invite by
 * name below; everyone with access and every live link with a role select whose last choice removes them; and who must
 * approve agent changes in other people's turns (D38). It replaces the old Invite panel. Only a manager sees it.
 */

const now = 1_796_490_000_000

const invite = (id: string, over: Partial<Invite> = {}): Invite => ({
  id,
  thread: 't1',
  role: 'commenter',
  target: 'person',
  name: 'Lee',
  rights: ['read', 'comment'],
  createdBy: 'local',
  createdAt: now - 7_200_000,
  expiresAt: now + 18 * 3_600_000,
  maxUses: 1,
  uses: 1,
  revokedAt: null,
  status: 'joined',
  joined: [{ participant: `guest:${id}:1`, name: 'Lee', at: now - 7_200_000 }],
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
    { participant: 'guest:inv_link:*', rights: ['read' as const], grantedBy: 'local', at: 3 },
  ],
})

const manager = access(['read', 'comment', 'queue', 'steer', 'approve', 'manage'])
const shared = ShareMessage.Loaded({
  threadId: 't1',
  access: manager,
  invites: [
    invite('inv_lee'),
    invite('inv_old', { status: 'revoked', revokedAt: 3_000 }),
    invite('inv_link', { target: 'anyone', role: 'viewer', name: null, rights: ['read'], maxUses: 10, uses: 3, status: 'joined', joined: [] }),
  ],
  names: { local: 'Sam', bea: 'Bea' },
  now,
})

const open = Locator.attr('data-share', 'open')

const openSheet = Effect.gen(function* () {
  const s = yield* HtmlScene.make(shareComponent, {})
  s.resolve(LoadShare, shared)
  s.click(open)
  s.resolve(LoadShare, shared)
  return s
})

describe('Share', () => {
  it('sits in the thread header, kept on a phone', () => {
    assert.strictEqual(shareButton.slot, 'thread.header.actions')
    assert.isTrue(shareButton.pinned)
  })

  it.effect('draws nothing for a person who may not manage the thread', () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(shareComponent, {})
      s.expectHas(LoadShare.make())
      s.resolve(LoadShare, ShareMessage.Loaded({ threadId: 't1', access: access(['read', 'comment']), invites: [], names: {}, now }))
      s.expect(open).toBeAbsent()
    }),
  )

  it.effect('lists the owner, people and guests with a role each, and the link for anyone with how many joined and when it ends', () =>
    Effect.gen(function* () {
      const s = yield* openSheet
      s.expect(Locator.attr('data-share', 'sheet')).toHaveAttribute('role', 'dialog')
      s.expect(Locator.attr('data-share-person', 'local')).toHaveText(/Sam\s*Owner$/)
      s.expect(Locator.attr('data-share-person', 'bea')).toHaveText(/Bea/)
      s.expect(Locator.attr('data-share-invite', 'inv_lee')).toHaveText(/Lee\s*Guest · joined 2h ago/)
      s.expect(Locator.attr('data-share-invite', 'inv_old')).toBeAbsent()
      s.expect(Locator.attr('data-share', 'link')).toHaveText(/Anyone with the link\s*3 of 10 joined · ends in 18 h/)
      s.expect(Locator.attr('data-share', 'no-link')).toBeAbsent()
    }),
  )

  it.effect('a role changes in place, and the last choice removes after asking', () =>
    Effect.gen(function* () {
      const s = yield* openSheet
      s.childEmit(SelectField, 'role-bea', SelectFieldEvents.Changed({ value: 'approver' }))
      s.expectHas(RunShareChange.make({ change: { _tag: 'Role', thread: 't1', participant: 'bea', label: 'Bea', role: 'approver' } }))
      s.resolve(RunShareChange, ShareMessage.Changed({ notice: 'Bea can approve.' }))
      s.resolve(LoadShare, shared)
      s.expect(Locator.attr('data-share', 'notice')).toHaveText('Bea can approve.')

      // A guest's role is its invitation's grant: changed through the guest pattern, removed by revoking the invitation.
      s.childEmit(SelectField, 'role-inv_lee', SelectFieldEvents.Changed({ value: 'member' }))
      s.expectHas(RunShareChange.make({ change: { _tag: 'Role', thread: 't1', participant: 'guest:inv_lee:*', label: 'Lee', role: 'member' } }))
      s.resolve(RunShareChange, ShareMessage.Changed({ notice: 'Lee can send.' }))
      s.resolve(LoadShare, shared)
      s.childEmit(SelectField, 'role-inv_lee', SelectFieldEvents.Changed({ value: 'remove' }))
      s.expectHas(AskShareChange.make({ change: { _tag: 'Revoke', thread: 't1', id: 'inv_lee', label: 'Lee' } }))
      s.resolve(AskShareChange, ShareMessage.Cancelled())
      s.childEmit(SelectField, 'role-bea', SelectFieldEvents.Changed({ value: 'remove' }))
      s.expectHas(AskShareChange.make({ change: { _tag: 'Unshare', thread: 't1', participant: 'bea', label: 'Bea' } }))
      s.resolve(AskShareChange, ShareMessage.Confirmed({ change: { _tag: 'Unshare', thread: 't1', participant: 'bea', label: 'Bea' } }))
      s.expectHas(RunShareChange.make({ change: { _tag: 'Unshare', thread: 't1', participant: 'bea', label: 'Bea' } }))
      s.resolve(RunShareChange, ShareMessage.Changed({ notice: 'Removed Bea.' }))
      s.resolve(LoadShare, shared)
    }),
  )

  // The lead's ask (owner round 38): "how do I quickly invite someone?" — one click on Copy link, as Docs and Figma.
  it.effect('Copy link mints the link for anyone as a viewer and puts it on the clipboard in one click; a second click copies the same link', () =>
    Effect.gen(function* () {
      const s = yield* openSheet
      s.click(Locator.attr('data-share', 'copy-link'))
      s.expectHas(CreateShareInvite.make({ thread: 't1', from: 'link', target: 'anyone', name: '', role: 'viewer' }))
      const minted = {
        from: 'link' as const,
        target: 'anyone' as const,
        role: 'viewer' as const,
        label: 'Anyone with the link',
        link: 'https://m.tail.ts.net/?thread=t1#login=xyz',
      }
      s.resolve(CreateShareInvite, ShareMessage.Minted({ minted }))
      s.resolve(CopyShareLink, ShareMessage.Copied({ copied: true }))
      s.resolve(LoadShare, shared)
      s.expect(Locator.attr('data-share', 'minted')).toHaveCount(1)
      s.expect(Locator.attr('data-share', 'copy')).toHaveText('Copied')
      s.click(Locator.attr('data-share', 'copy-link'))
      s.expectHas(CopyShareLink.make({ link: minted.link }))
      s.resolve(CopyShareLink, ShareMessage.Copied({ copied: true }))
      // The QR code waits behind its own button.
      s.expect(Locator.attr('data-share', 'qr-code')).toBeAbsent()
      s.click(Locator.attr('data-share', 'qr'))
      s.expectHas(MakeShareQr.make({ link: minted.link }))
      // Owner round 40: a crisp QR, an SVG image as Pair a phone draws it, never half-block text.
      // The kit's QR code (owner round 40): square modules from an SVG mask on a plate, named for a screen reader.
      s.resolve(MakeShareQr, ShareMessage.QrReady({ qr: { mask: 'url("data:image/svg+xml,%3Csvg%3E")', modules: 25 } }))
      s.expect(Locator.attr('data-share', 'qr-code')).toHaveAttribute('role', 'img')
      s.expect(Locator.attr('data-share', 'qr-code')).toHaveAttribute('aria-label', 'QR code of the link')
      s.expect(Locator.attr('data-share', 'qr-code')).toHaveAttribute('data-qr-modules', '25')
    }),
  )

  it.effect('a link for one person comments by default (D17), and any role can be picked before copying', () =>
    Effect.gen(function* () {
      const s = yield* openSheet
      s.childEmit(SelectField, 'link-target', SelectFieldEvents.Changed({ value: 'person' }))
      s.click(Locator.attr('data-share', 'copy-link'))
      s.expectHas(CreateShareInvite.make({ thread: 't1', from: 'link', target: 'person', name: '', role: 'commenter' }))
      s.resolve(CreateShareInvite, ShareMessage.ChangeFailed({ message: 'No browser-reachable address. Try again.' }))
      s.childEmit(SelectField, 'link-role', SelectFieldEvents.Changed({ value: 'approver' }))
      s.click(Locator.attr('data-share', 'copy-link'))
      s.expectHas(CreateShareInvite.make({ thread: 't1', from: 'link', target: 'person', name: '', role: 'approver' }))
      s.resolve(CreateShareInvite, ShareMessage.ChangeFailed({ message: 'No browser-reachable address. Try again.' }))
    }),
  )

  it.effect('invites one person by name with a role; the link is copied and shown on the spot', () =>
    Effect.gen(function* () {
      const s = yield* openSheet
      s.expect(Locator.attr('data-share', 'invite')).toHaveAttribute('disabled', '')
      s.type(Locator.attr('data-share', 'invite-name'), 'Mia')
      s.childEmit(SelectField, 'invite-role', SelectFieldEvents.Changed({ value: 'member' }))
      s.submit(Locator.attr('data-share', 'invite-row'))
      s.expectHas(CreateShareInvite.make({ thread: 't1', from: 'name', target: 'person', name: 'Mia', role: 'member' }))
      const minted = {
        from: 'name' as const,
        target: 'person' as const,
        role: 'member' as const,
        label: 'Mia',
        link: 'https://m.tail.ts.net/?thread=t1#login=abc',
      }
      s.resolve(CreateShareInvite, ShareMessage.Minted({ minted }))
      s.expectHas(CopyShareLink.make({ link: minted.link }))
      s.resolve(CopyShareLink, ShareMessage.Copied({ copied: false }))
      s.resolve(LoadShare, shared)
      s.expect(Locator.inside(Locator.attr('data-share', 'minted'), Locator.attr('data-share', 'copy'))).toHaveText('Copy')
      s.expect(Locator.attr('role', 'alert')).toHaveText('This browser refused the clipboard: select the link and copy it.')
    }),
  )

  it.effect('who must approve agent changes in other people’s turns is one choice on the sheet (D38)', () =>
    Effect.gen(function* () {
      const s = yield* openSheet
      s.expect(Locator.attr('data-share', 'policy')).toHaveCount(1)
      // Picking the policy it already has changes nothing.
      s.childEmit(SelectField, 'policy', SelectFieldEvents.Changed({ value: 'by-role' }))
      s.childEmit(SelectField, 'policy', SelectFieldEvents.Changed({ value: 'everyone' }))
      s.expectHas(RunShareChange.make({ change: { _tag: 'Approvals', thread: 't1', policy: 'everyone' } }))
      s.resolve(RunShareChange, ShareMessage.Changed({ notice: "Others' agent changes: ask for everyone else." }))
      s.resolve(LoadShare, shared)
    }),
  )
})
