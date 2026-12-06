// @vitest-environment happy-dom
import { HtmlLocator, HtmlScene } from '@effect/ui/html/testing'
import { Locator } from '@effect/ui/testing'
import { describe, it } from '@effect/vitest'
import type { Invite } from '../src/contracts.ts'
import { Effect } from 'effect'
import { encodeQr } from '@maocode/web-plugin/qr-encode'
import { AskRevoke, CopyLink, CreateInvite, InviteMessage, InviteNoDeps, LoadInvites, RevokeInvite } from '../src/ui/invite.ts'

/**
 * The Invite panel (plans/04-federation-multiplayer.md C6): invite one person or anyone with the link, as a viewer or a member who
 * may also approve, and see the browser link with its QR code; below it, who joined through each invitation and a
 * Revoke behind a confirmation. When no browser-reachable URL is configured the sheet shows the operation's three
 * fixes and keeps the form, instead of ending on an error.
 */

const link = 'https://mates.tail1234.ts.net:7340/?thread=t1#login=abcdefghijklmnopqrstuvwxyz'

const invite = (id: string, over: Partial<Invite> = {}): Invite => ({
  id,
  thread: 't1',
  role: 'member',
  target: 'person',
  name: 'Bea',
  rights: ['read', 'queue', 'steer'],
  createdBy: 'owner',
  createdAt: 1_700_000_000_000,
  expiresAt: 1_700_086_400_000,
  maxUses: 1,
  uses: 0,
  revokedAt: null,
  status: 'pending',
  joined: [],
  ...over,
})

/** The exact `InviteFailure` hint `invites.create` gives when no browser-reachable URL exists: three fixes, no dead end. */
const noOriginHint =
  'Name the address a guest’s browser reaches, one of: this machine’s tailnet URL (`mao config set web-auth.publicUrl http://<host>.ts.net:<port>`), an https tunnel URL (`tailscale funnel <port>` or `cloudflared tunnel --url http://127.0.0.1:<port>`, then set it as web-auth.publicUrl), or `--origin <url>` for this invitation.'

const inRow = (id: string, locator: Locator.Locator) => Locator.inside(Locator.attr('data-invite-row', id), locator)

const loaded = (threadId: string, invites: ReadonlyArray<Invite>) => InviteMessage.Loaded({ threadId, invites: [...invites] })

describe('Invite on Effect UI', () => {
  it.effect('scene: with no thread open it says where an invitation belongs', () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(InviteNoDeps, {})
      s.resolve(LoadInvites, loaded('', [])).expect(Locator.attr('data-invite-empty', '')).toExist().expect(Locator.attr('data-invite', 'open')).toBeAbsent()
    }),
  )

  it.effect('scene: the Invite button opens the sheet with the role, the target and the name field', () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(InviteNoDeps, {})
      s.resolve(LoadInvites, loaded('t1', []))
        .expect(Locator.attr('data-invite', 'open'))
        .toHaveText('Invite')
        .click(Locator.attr('data-invite', 'open'))
        .expect(Locator.attr('data-invite-sheet', ''))
        .toExist()
        .expect(Locator.attr('data-invite-role', 'viewer'))
        .toHaveAttribute('aria-pressed', 'false')
        .expect(Locator.attr('data-invite-role', 'commenter'))
        .toHaveAttribute('aria-pressed', 'true')
        .expect(Locator.attr('data-invite-role', 'member'))
        .toHaveAttribute('aria-pressed', 'false')
        .expect(Locator.attr('data-invite-target', 'person'))
        .toHaveAttribute('aria-pressed', 'true')
        .expect(Locator.attr('data-invite-target', 'anyone'))
        .toHaveAttribute('aria-pressed', 'false')
        .expect(Locator.attr('data-invite-approve', ''))
        .toBeAbsent()
        .expect(HtmlLocator.label('Name'))
        .toExist()
    }),
  )

  // D17: the role follows the target (one person comments, a link only reads) until the person picks one.
  it.effect('scene: a link for anyone defaults to Viewer, and a picked role stays when the target changes', () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(InviteNoDeps, {})
      s.resolve(LoadInvites, loaded('t1', []))
        .click(Locator.attr('data-invite', 'open'))
        .click(Locator.attr('data-invite-target', 'anyone'))
        .expect(Locator.attr('data-invite-role', 'viewer'))
        .toHaveAttribute('aria-pressed', 'true')
        .click(Locator.attr('data-invite-target', 'person'))
        .expect(Locator.attr('data-invite-role', 'commenter'))
        .toHaveAttribute('aria-pressed', 'true')
        .click(Locator.attr('data-invite-role', 'member'))
        .click(Locator.attr('data-invite-target', 'anyone'))
        .expect(Locator.attr('data-invite-role', 'member'))
        .toHaveAttribute('aria-pressed', 'true')
        .expect(Locator.attr('data-invite-approve', ''))
        .toExist()
    }),
  )

  it.effect('scene: a viewer invitation hides "can approve", and creating asks for the exact invitation', () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(InviteNoDeps, {})
      s.resolve(LoadInvites, loaded('t1', []))
        .click(Locator.attr('data-invite', 'open'))
        .click(Locator.attr('data-invite-role', 'viewer'))
        .expect(Locator.attr('data-invite-approve', ''))
        .toBeAbsent()
        .click(Locator.attr('data-invite-target', 'anyone'))
        .expect(HtmlLocator.label('Name'))
        .toBeAbsent()
        .click(Locator.attr('data-invite', 'create'))
        .expectExact(CreateInvite.make({ thread: 't1', role: 'viewer', target: 'anyone', approve: false }))
        .resolve(CreateInvite, InviteMessage.CreateFailed({ message: 'InviteFailure: forbidden', hint: null }))
    }),
  )

  it.effect('scene: the created link comes with Copy and the QR code, and the row joins the list', () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(InviteNoDeps, {})
      s.resolve(LoadInvites, loaded('t1', []))
        .click(Locator.attr('data-invite', 'open'))
        .type(HtmlLocator.label('Name'), ' Bea ')
        .click(Locator.attr('data-invite', 'create'))
        .expectExact(CreateInvite.make({ thread: 't1', role: 'commenter', target: 'person', name: 'Bea', approve: false }))
        .resolve(
          CreateInvite,
          InviteMessage.Created({
            invite: invite('inv_aaaaaaaaaaaaaaaa'),
            link,
            warnings: [],
            qr: encodeQr(link),
          }),
        )
        .expect(Locator.attr('data-invite', 'link'))
        .toHaveValue(link)
        .expect(Locator.attr('data-invite-qr', ''))
        .toHaveAttribute('role', 'img')
        .expect(Locator.attr('data-invite-qr', ''))
        .toHaveAttribute('data-qr-modules', String(encodeQr(link).modules))
        .click(Locator.attr('data-invite', 'copy'))
        .expectExact(CopyLink.make({ link }))
        .resolve(CopyLink, InviteMessage.Copied())
        .expect(Locator.attr('data-invite', 'copy'))
        .toHaveText('Copied')
        .click(Locator.attr('data-invite', 'close'))
        .expect(Locator.attr('data-invite-row', 'inv_aaaaaaaaaaaaaaaa'))
        .toExist()
    }),
  )

  it.effect('scene: who joined is named, and Revoke asks first, then marks the row revoked', () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(InviteNoDeps, {})
      const bea = invite('inv_aaaaaaaaaaaaaaaa', {
        status: 'joined',
        uses: 1,
        joined: [{ participant: 'guest:inv_aaaaaaaaaaaaaaaa:1', name: 'Bea', at: 1_700_000_100_000 }],
      })
      s.resolve(LoadInvites, loaded('t1', [bea]))
        .expect(inRow(bea.id, Locator.text('Member · one person · Bea')))
        .toExist()
        .expect(inRow(bea.id, Locator.text('Joined: Bea')))
        .toExist()
        .expect(inRow(bea.id, Locator.text('Joined')))
        .toExist()
        .click(inRow(bea.id, Locator.attr('data-invite', 'revoke')))
        .expectExact(AskRevoke.make({ id: bea.id }))
        .resolve(AskRevoke, InviteMessage.CancelledRevoke())
        .expectNone()
        .click(inRow(bea.id, Locator.attr('data-invite', 'revoke')))
        .resolve(AskRevoke, InviteMessage.ConfirmedRevoke({ id: bea.id }))
        .expectExact(RevokeInvite.make({ id: bea.id, thread: 't1' }))
        .resolve(RevokeInvite, InviteMessage.Revoked({ invite: { ...bea, revokedAt: 1_700_000_200_000, status: 'revoked' } }))
        .expect(inRow(bea.id, Locator.text('Revoked')))
        .toExist()
        .expect(inRow(bea.id, Locator.attr('data-invite', 'revoke')))
        .toBeAbsent()
    }),
  )

  it.effect('scene: with no usable URL, the sheet shows the operation’s three options and keeps the form', () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(InviteNoDeps, {})
      s.resolve(LoadInvites, loaded('t1', []))
        .click(Locator.attr('data-invite', 'open'))
        .click(Locator.attr('data-invite', 'create'))
        .resolve(
          CreateInvite,
          InviteMessage.CreateFailed({
            message: 'InviteFailure: no browser-reachable URL is configured, so the invitation link would only open on this machine',
            hint: noOriginHint,
          }),
        )
        .expect(Locator.attr('data-invite-hint', ''))
        .toHaveText(noOriginHint)
        .expect(Locator.text('tailnet URL'))
        .toExist()
        .expect(Locator.text('https tunnel URL'))
        .toExist()
        .expect(Locator.text('--origin'))
        .toExist()
        .expect(Locator.attr('data-invite', 'create'))
        .toExist()
    }),
  )

  it.effect('scene: a failed list shows why as an alert, without claiming there is no invitation', () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(InviteNoDeps, {})
      s.resolve(
        LoadInvites,
        InviteMessage.Failed({ threadId: 't1', message: 'InviteFailure: membership is not loaded — Enable it with `mao plugins enable members`' }),
      )
        .expect(HtmlLocator.role('alert'))
        .toHaveText('InviteFailure: membership is not loaded — Enable it with `mao plugins enable members`')
        .expect(Locator.attr('data-invite-empty', ''))
        .toBeAbsent()
    }),
  )
})
