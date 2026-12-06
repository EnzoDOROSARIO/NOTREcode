import { Command, Component, UiSchema, type View } from '@effect/ui'
import { Html } from '@effect/ui/html'
import { css } from '@maocode/design/css'
import { ApprovalPolicy, type Right, ThreadAccess, threadsAccess, threadsApprovalsSet, threadsShare, threadsUnshare } from '@maocode/members/contracts'
import { participantsResolve } from '@maocode/participants/contracts'
import { TextKit } from '@maocode/runtime-contracts/text'
import { IslandEvents, type IslandModule, IslandParams } from '@maocode/web-plugin'
import { askPerson } from '@maocode/web-plugin/ask-person'
import { buttonClasses } from '@maocode/web-plugin/button-classes'
import { KernelClient } from '@maocode/web-plugin/client'
import { copyText } from '@maocode/web-plugin/clipboard'
import { classes, phoneTargets } from '@maocode/web-plugin/design'
import { PageDialog } from '@maocode/web-plugin/dialog'
import { describeError } from '@maocode/web-plugin/errors'
import { headerChip } from '@maocode/web-plugin/header-chip'
import { iconMasks } from '@maocode/web-plugin/icons'
import { SelectField } from '@maocode/web-plugin/select-field'
import { Clock, Effect, Layer, Schema } from 'effect'
import { Invite, invitesCreate, invitesList, invitesRevoke } from '../contracts.ts'

/**
 * Share, in the thread header (multiplayer M8, §8.6; rebuilt for owner round 38 after Google Docs', Figma's, Notion's and
 * Linear's share): on top, Copy link with who it lets in (anyone with the link, or one person) and their role — one click
 * mints the link and puts it on the clipboard, its QR code behind a small button; below, invite one person by name; then
 * everyone with access and every live link, each with a role select whose last choice removes them (Docs); and who must
 * approve an agent's changes in another person's turn (D38). This one surface replaces the old Invite panel. Roles change in place through
 * `threads.share` (an invitation's guests through their grant pattern); removing a person is `threads.unshare`, a guest or
 * the link `invites.revoke`. Only a person who may manage the thread sees Share.
 */

/** The four roles the sheet offers, as their rights (the invitation roles of D17, plus approve). */
const roleRights = {
  viewer: ['read'],
  commenter: ['read', 'comment'],
  member: ['read', 'queue', 'steer'],
  approver: ['read', 'queue', 'steer', 'approve'],
} as const satisfies Record<string, ReadonlyArray<Right>>
const RoleChoice = Schema.Literals(['viewer', 'commenter', 'member', 'approver'])
type RoleChoice = typeof RoleChoice.Type

const roleOptions: ReadonlyArray<{ readonly value: RoleChoice; readonly label: string }> = [
  { value: 'viewer', label: 'Can view' },
  { value: 'commenter', label: 'Can comment' },
  { value: 'member', label: 'Can send' },
  { value: 'approver', label: 'Can approve' },
]

/** The role a set of rights adds up to; `manage` has no choice here, it reads as its own word. */
const choiceOf = (rights: ReadonlyArray<string>): RoleChoice => {
  if (rights.includes('approve')) return 'approver'
  if (rights.includes('queue') || rights.includes('steer')) return 'member'
  if (rights.includes('comment')) return 'commenter'
  return 'viewer'
}

const policyOptions: ReadonlyArray<{ readonly value: ApprovalPolicy; readonly label: string }> = [
  { value: 'everyone', label: 'Ask for everyone else' },
  { value: 'by-role', label: 'Ask unless they can approve' },
  { value: 'nobody', label: 'Never ask' },
]

export const ShareChange = Schema.Union([
  Schema.TaggedStruct('Unshare', { thread: Schema.String, participant: Schema.String, label: Schema.String }),
  Schema.TaggedStruct('Revoke', { thread: Schema.String, id: Schema.String, label: Schema.String }),
  Schema.TaggedStruct('Role', { thread: Schema.String, participant: Schema.String, label: Schema.String, role: RoleChoice }),
  Schema.TaggedStruct('Approvals', { thread: Schema.String, policy: ApprovalPolicy }),
])
export type ShareChange = typeof ShareChange.Type

const LinkTarget = Schema.Literals(['anyone', 'person'])
type LinkTarget = typeof LinkTarget.Type

const targetOptions: ReadonlyArray<{ readonly value: LinkTarget; readonly label: string }> = [
  { value: 'anyone', label: 'Anyone with the link' },
  { value: 'person', label: 'One person' },
]

/**
 * A link just made: the server keeps no code, so the sheet shows it until it closes. `from` says which row made it (the
 * link row or the invite-by-name row) and `role` what it grants, so Copy link copies it again instead of minting another.
 */
const Minted = Schema.Struct({ from: Schema.Literals(['link', 'name']), target: LinkTarget, role: RoleChoice, label: Schema.String, link: Schema.String })

export const ShareMessage = UiSchema.TaggedEnum({
  Loaded: {
    threadId: Schema.String,
    access: ThreadAccess,
    invites: Schema.Array(Invite),
    names: Schema.Record(Schema.String, Schema.String),
    now: Schema.Number,
  },
  Hidden: {},
  Opened: {},
  Closed: {},
  TypedName: { value: Schema.String },
  PickedInviteRole: { value: Schema.String },
  ClickedInvite: {},
  PickedLinkTarget: { value: Schema.String },
  PickedLinkRole: { value: Schema.String },
  /** The top row's one action: mint the link (once per target and role) and copy it. */
  ClickedCopyLink: {},
  Minted: { minted: Minted },
  CopyLink: {},
  Copied: { copied: Schema.Boolean },
  ToggledQr: {},
  QrReady: { qr: Schema.String },
  /** A row's role select: a role, or `remove` (the last choice, Docs' Remove access). */
  PickedRole: { participant: Schema.String, label: Schema.String, value: Schema.String, invite: Schema.NullOr(Schema.String) },
  PickedPolicy: { value: Schema.String },
  Asked: { change: ShareChange },
  Confirmed: { change: ShareChange },
  Cancelled: {},
  Changed: { notice: Schema.String },
  ChangeFailed: { message: Schema.String },
})
export type ShareMessage = typeof ShareMessage.Type

const isGuestPattern = (participant: string) => participant.startsWith('guest:')
const guestPattern = (invite: string) => `guest:${invite}:*`

/** Who has access to the panel's thread, and its invitations; a refused read (no members, a guest's page) hides Share. */
export class LoadShare extends Command.Service<LoadShare>()('invites/LoadShare', { args: {}, success: ShareMessage, mode: 'switch' }) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* KernelClient
      const thread = (yield* IslandParams)['threadId'] ?? ''
      return () =>
        thread === ''
          ? Effect.succeed(ShareMessage.Hidden())
          : Effect.gen(function* () {
              const access = yield* client.invoke(threadsAccess, { thread })
              const now = yield* Clock.currentTimeMillis
              if (!access.rights.includes('manage')) return ShareMessage.Loaded({ threadId: thread, access, invites: [], names: {}, now })
              const ids = [
                ...(access.createdBy === null ? [] : [access.createdBy]),
                ...access.grants.map(grant => grant.participant).filter(id => !isGuestPattern(id)),
              ]
              // Profiles name the people; with the participants plugin off each row keeps its id.
              const names = client.invoke(participantsResolve, { ids }).pipe(
                Effect.map(answer => Object.fromEntries(answer.profiles.map(profile => [profile.participant, profile.name] as const))),
                Effect.orElseSucceed((): Record<string, string> => ({})),
              )
              const [page, named] = yield* Effect.all([client.invoke(invitesList, { thread }), names])
              return ShareMessage.Loaded({ threadId: thread, access, invites: page.invites, names: named, now })
            }).pipe(Effect.catch(() => Effect.succeed(ShareMessage.Hidden())))
    }),
  )
}

/** `invites.create` from the sheet: one named person, or the link for anyone; the link comes back once. */
export class CreateShareInvite extends Command.Service<CreateShareInvite>()('invites/CreateShareInvite', {
  args: { thread: Schema.String, from: Schema.Literals(['link', 'name']), target: LinkTarget, name: Schema.String, role: RoleChoice },
  success: ShareMessage,
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* KernelClient
      return (args: {
        readonly thread: string
        readonly from: 'link' | 'name'
        readonly target: LinkTarget
        readonly name: string
        readonly role: RoleChoice
      }) => {
        const role = args.role === 'approver' ? 'member' : args.role
        const base = { thread: args.thread, target: args.target, role, approve: args.role === 'approver' }
        return client.invoke(invitesCreate, args.target === 'person' && args.name !== '' ? { ...base, name: args.name } : base).pipe(
          Effect.match({
            onSuccess: created =>
              ShareMessage.Minted({
                minted: {
                  from: args.from,
                  target: args.target,
                  role: args.role,
                  label: args.name !== '' ? args.name : args.target === 'anyone' ? 'Anyone with the link' : 'One person',
                  link: created.link,
                },
              }),
            onFailure: error => ShareMessage.ChangeFailed({ message: `${describeError(error)}. Try again.` }),
          }),
        )
      }
    }),
  )
}

/** The link as a QR code a phone camera reads (`uqr`, loaded with the first one). */
export class MakeShareQr extends Command.Service<MakeShareQr>()('invites/MakeShareQr', { args: { link: Schema.String }, success: ShareMessage }) {
  static readonly layer = this.toLayer(
    Effect.succeed(({ link }: { readonly link: string }) =>
      Effect.promise(() => import('uqr')).pipe(Effect.map(qr => ShareMessage.QrReady({ qr: qr.renderUnicodeCompact(link, { border: 2 }) }))),
    ),
  )
}

/** The link just made, onto the clipboard; a browser that refuses both paths leaves the field to select by hand. */
export class CopyShareLink extends Command.Service<CopyShareLink>()('invites/CopyShareLink', { args: { link: Schema.String }, success: ShareMessage }) {
  static readonly layer = this.toLayer(
    Effect.succeed(({ link }: { readonly link: string }) => Effect.map(copyText(link), copied => ShareMessage.Copied({ copied }))),
  )
}

/** Remove asks first, in the page dialog: the person or the invitation's guests lose the thread at once. */
export class AskShareChange extends Command.Service<AskShareChange>()('invites/AskShareChange', { args: { change: ShareChange }, success: ShareMessage }) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const dialogs = yield* PageDialog
      return ({ change }: { readonly change: ShareChange }) =>
        askPerson<ShareMessage>(dialogs, {
          plugin: 'invites',
          title: change._tag === 'Revoke' || change._tag === 'Unshare' ? `Remove ${change.label} from this thread?` : 'Change access?',
          body:
            change._tag === 'Revoke'
              ? 'Every browser this invitation let in loses the thread now.'
              : 'They lose this thread now, unless a team role still lets them in.',
          confirmLabel: 'Remove',
          tone: 'danger',
          yes: ShareMessage.Confirmed({ change }),
          no: ShareMessage.Cancelled(),
          busy: message => ShareMessage.ChangeFailed({ message }),
        })
    }),
  )
}

const changed = (change: ShareChange): string => {
  switch (change._tag) {
    case 'Unshare':
    case 'Revoke':
      return `Removed ${change.label}.`
    case 'Role':
      return `${change.label} ${roleOptions.find(option => option.value === change.role)?.label.toLowerCase() ?? change.role}.`
    case 'Approvals':
      return `Others' agent changes: ${policyOptions.find(option => option.value === change.policy)?.label.toLowerCase() ?? change.policy}.`
  }
}

/** A change the person made; the sheet reads who has access again afterwards. */
export class RunShareChange extends Command.Service<RunShareChange>()('invites/RunShareChange', { args: { change: ShareChange }, success: ShareMessage }) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* KernelClient
      const settled = <A, E>(change: ShareChange, call: Effect.Effect<A, E>) =>
        call.pipe(
          Effect.match({
            onSuccess: () => ShareMessage.Changed({ notice: changed(change) }),
            onFailure: error => ShareMessage.ChangeFailed({ message: `${describeError(error)}. Try again.` }),
          }),
        )
      return ({ change }: { readonly change: ShareChange }) => {
        switch (change._tag) {
          case 'Revoke':
            return settled(change, client.invoke(invitesRevoke, { id: change.id, confirm: true }))
          case 'Unshare':
            return settled(change, client.invoke(threadsUnshare, { thread: change.thread, with: change.participant }))
          case 'Role':
            return settled(change, client.invoke(threadsShare, { thread: change.thread, with: change.participant, rights: [...roleRights[change.role]] }))
          case 'Approvals':
            return settled(change, client.invoke(threadsApprovalsSet, { thread: change.thread, policy: change.policy }))
        }
      }
    }),
  )
}

/** How long until a moment, in a row's words: "18 h", "3 d". */
const until = (now: number, at: number): string => {
  const hours = Math.max(0, Math.round((at - now) / 3_600_000))
  if (hours < 1) return 'under an hour'
  return hours < 48 ? `${hours} h` : `${Math.round(hours / 24)} d`
}

const styles = {
  layer: css.class({
    position: 'fixed',
    inset: 0,
    zIndex: 40,
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'center',
    padding: 2,
    phone: { padding: 0, alignItems: 'flex-end' },
  }),
  backdrop: css.class({ position: 'absolute', inset: 0, backgroundColor: 'backdrop' }),
  sheet: css.class({
    position: 'relative',
    display: 'flex',
    flexDirection: 'column',
    gap: 2,
    width: '100%',
    maxWidth: '520px',
    maxHeight: '80vh',
    overflowY: 'auto',
    padding: 2,
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: 'border',
    borderRadius: 'lg',
    backgroundColor: 'bg-raised',
    boxShadow: 'popover',
    color: 'fg',
    textAlign: 'left',
    phone: { maxHeight: '88vh', borderBottomLeftRadius: 'none', borderBottomRightRadius: 'none', borderBottomWidth: 'none' },
  }),
  head: css.class({ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 1 }),
  title: css.class({ margin: 0, fontSize: 'md', fontWeight: 'medium' }),
  // Docs' and Figma's first row: who, what role, Invite — one line on a desktop, the field over the two on a phone.
  invite: css.class({ display: 'flex', alignItems: 'center', gap: 1, phone: { flexWrap: 'wrap' } }),
  field: css.class({
    flex: '1 1 auto',
    minWidth: 0,
    boxSizing: 'border-box',
    height: '32px',
    paddingInline: 1.25,
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: 'border',
    borderRadius: 'md',
    backgroundColor: 'bg',
    color: 'fg',
    font: 'inherit',
    fontSize: 'sm',
    _focusVisible: { outlineWidth: '2px', outlineStyle: 'solid', outlineColor: 'focus', outlineOffset: '1px' },
    phone: { flexBasis: '100%', height: '44px' },
  }),
  // Figma's Copy link sits at the row's end; on a phone it takes the row under the two choices.
  copyLink: css.class({ marginLeft: 'auto', phone: { marginLeft: 0, flexBasis: '100%' } }),
  minted: css.class({ display: 'flex', alignItems: 'center', gap: 1 }),
  // A QR code drawn in half-block characters: a fixed small mono size keeps its squares square and its width under 390 px.
  qr: css.class({
    alignSelf: 'center',
    margin: 0,
    fontFamily: 'mono',
    lineHeight: 'none',
    color: 'fg',
    whiteSpace: 'pre',
    userSelect: 'none',
    $raw: { fontSize: '6px' },
  }),
  link: css.class({ flex: '1 1 auto', minWidth: 0, fontFamily: 'mono', fontSize: 'xs', color: 'fg-muted' }),
  section: css.class({ display: 'flex', flexDirection: 'column', gap: 0.5 }),
  label: css.class({ margin: 0, color: 'fg-muted', fontSize: 'xs', fontWeight: 'medium' }),
  list: css.class({ margin: 0, padding: 0, listStyle: 'none', display: 'flex', flexDirection: 'column' }),
  row: css.class({ display: 'flex', alignItems: 'center', gap: 1.25, minHeight: '44px', paddingBlock: 0.5 }),
  // The person's initial on a quiet tile: a 6 px square, never a pill.
  tile: css.class({
    flex: 'none',
    display: 'inline-flex',
    alignItems: 'center',
    justifyContent: 'center',
    width: '28px',
    height: '28px',
    borderRadius: 'md',
    backgroundColor: 'bg-hover',
    color: 'fg-muted',
    fontSize: 'xs',
    fontWeight: 'medium',
  }),
  linkTile: css.class({ width: '14px', height: '14px' }),
  who: css.class({ flex: '1 1 auto', minWidth: 0, display: 'flex', flexDirection: 'column', gap: 0.25 }),
  name: css.class({ fontSize: 'sm', fontWeight: 'medium', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }),
  facts: css.class({ color: 'fg-muted', fontSize: 'xs', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }),
  fixed: css.class({ color: 'fg-muted', fontSize: 'sm', whiteSpace: 'nowrap', paddingInline: 1.25 }),
  policy: css.class({ display: 'flex', alignItems: 'center', gap: 1.25, minHeight: '44px', phone: { flexWrap: 'wrap' } }),
  error: css.class({ margin: 0, color: 'danger-ink', fontSize: 'sm' }),
  note: css.class({ margin: 0, color: 'fg-muted', fontSize: 'sm' }),
}

const Model = Schema.Struct({
  threadId: Schema.String,
  access: Schema.NullOr(ThreadAccess),
  /** Profile names by participant id; a person with no profile shows their id. */
  names: Schema.Record(Schema.String, Schema.String),
  invites: Schema.Array(Invite),
  now: Schema.Number,
  open: Schema.Boolean,
  busy: Schema.Boolean,
  error: Schema.String,
  notice: Schema.String,
  /** The invite row: the name typed and the role picked (a named person defaults to commenter, D17). */
  inviteName: Schema.String,
  inviteRole: RoleChoice,
  /** The link row: who the link lets in and their role (a link for anyone only reads by default, D17). */
  linkTarget: LinkTarget,
  linkRole: RoleChoice,
  minted: Schema.NullOr(Minted),
  copied: Schema.Boolean,
  qr: Schema.String,
  qrOpen: Schema.Boolean,
})
type Model = typeof Model.Type

const initials = (name: string) =>
  name
    .split(/[\s:_-]+/u)
    .filter(word => word !== '')
    .slice(0, 2)
    .map(word => word.charAt(0).toUpperCase())
    .join('') || '?'

/** One role select per row; its last choice removes access (Docs' Remove access, Figma's "Remove"). */
const roleSelect = (
  h: Html.H<ShareMessage>,
  options: {
    readonly id: string
    readonly label: string
    readonly rights: ReadonlyArray<string>
    readonly participant: string
    readonly invite: string | null
    readonly removeLabel: string
    readonly disabled: boolean
  },
) =>
  SelectField(h, {
    key: `role-${options.id}`,
    props: {
      id: `share-role-${options.id}`,
      label: `Access for ${options.label}`,
      value: choiceOf(options.rights),
      disabled: options.disabled,
      options: [...roleOptions, { value: 'remove', label: options.removeLabel }],
    },
    onEmit: ({ value }) => ShareMessage.PickedRole({ participant: options.participant, label: options.label, value, invite: options.invite }),
  })

const personRow = (
  h: Html.H<ShareMessage>,
  model: Model,
  row: { readonly key: string; readonly label: string; readonly facts: string; readonly control: View.Children<ShareMessage>[number] },
) =>
  h.li
    .key(row.key)
    .class(styles.row)
    .attr('data-share-person', row.key)
    .children(
      h.span.class(styles.tile).attr('aria-hidden', 'true').children(initials(row.label)),
      h.span
        .class(styles.who)
        .children(h.span.class(styles.name).children(row.label), row.facts === '' ? null : h.span.class(styles.facts).children(row.facts)),
      row.control,
    )

const mintedRow = (h: Html.H<ShareMessage>, model: Model, from: 'link' | 'name') =>
  model.minted === null || model.minted.from !== from
    ? null
    : h.div
        .class(styles.minted)
        .attr('data-share', 'minted')
        .children(
          h.input
            .class(classes(styles.field, styles.link))
            .attr('type', 'text')
            .attr('readonly', '')
            .attr('aria-label', `Invite link for ${model.minted.label}`)
            .value(model.minted.link),
          h.button
            .attr('type', 'button')
            .class(buttonClasses.secondarySm)
            .attr('data-share', 'copy')
            .on('click', ShareMessage.CopyLink())
            .children(
              h.span.class(classes(headerChip.icon, model.copied ? iconMasks.check : iconMasks.copy)).attr('aria-hidden', 'true'),
              model.copied ? 'Copied' : 'Copy',
            ),
          h.button
            .attr('type', 'button')
            .class(buttonClasses.iconSm)
            .attr('data-share', 'qr')
            .attr('aria-label', 'QR code')
            .attr('aria-pressed', model.qrOpen ? 'true' : 'false')
            .on('click', ShareMessage.ToggledQr())
            .children(h.span.class(iconMasks.qr).attr('aria-hidden', 'true')),
        )

const qrView = (h: Html.H<ShareMessage>, model: Model, from: 'link' | 'name') =>
  model.qrOpen && model.qr !== '' && model.minted?.from === from
    ? h.pre.class(styles.qr).attr('data-share', 'qr-code').attr('role', 'img').attr('aria-label', 'QR code of the link').children(model.qr)
    : null

const sheetView = (h: Html.H<ShareMessage>, model: Model, access: typeof ThreadAccess.Type) => {
  const rightsOf = (participant: string) => access.grants.find(grant => grant.participant === participant)?.rights ?? []
  const people = access.grants.filter(grant => !isGuestPattern(grant.participant) && grant.participant !== access.createdBy)
  const live = model.invites.filter(invite => invite.status === 'joined' || invite.status === 'pending')
  const guests = live.filter(invite => invite.target === 'person')
  const links = live.filter(invite => invite.target === 'anyone')
  // A guest's role is its invitation's grant, which a role change rewrites; the invitation keeps the role it was made with.
  const grantOf = (invite: Invite) =>
    access.grants.some(grant => grant.participant === guestPattern(invite.id)) ? rightsOf(guestPattern(invite.id)) : invite.rights
  const ownerName = access.createdBy === null ? '' : (model.names[access.createdBy] ?? access.createdBy)
  const guestLabel = (invite: Invite) => invite.joined.map(guest => guest.name ?? guest.participant).join(', ') || invite.name || 'One person'
  const guestFacts = (invite: Invite) =>
    invite.status === 'joined'
      ? `Guest · joined ${TextKit.age({ now: model.now, at: invite.joined[0]?.at ?? invite.createdAt, style: 'detail' })}`
      : `Invited · not joined · ends in ${until(model.now, invite.expiresAt)}`
  return h.div
    .class(styles.layer)
    .attr('data-share', 'sheet')
    .attr('role', 'dialog')
    .attr('aria-modal', 'true')
    .attr('aria-label', 'Share this thread')
    .on('keydown', ({ key }) => (key === 'Escape' ? ShareMessage.Closed() : undefined))
    .children(
      h.div.class(styles.backdrop).on('click', ShareMessage.Closed()),
      h.div.class(classes(styles.sheet, phoneTargets)).children(
        h.div
          .class(styles.head)
          .children(
            h.h2.class(styles.title).children('Share'),
            h.button
              .attr('type', 'button')
              .class(buttonClasses.iconSm)
              .attr('data-share', 'close')
              .attr('aria-label', 'Close')
              .on('click', ShareMessage.Closed())
              .children(h.span.class(iconMasks.close).attr('aria-hidden', 'true')),
          ),
        h.section.class(styles.section).children(
          h.div
            .class(styles.invite)
            .attr('data-share', 'link-row')
            .children(
              SelectField(h, {
                key: 'link-target',
                props: { id: 'share-link-target', label: 'Who the link lets in', value: model.linkTarget, options: [...targetOptions] },
                onEmit: ({ value }) => ShareMessage.PickedLinkTarget({ value }),
              }),
              SelectField(h, {
                key: 'link-role',
                props: { id: 'share-link-role', label: 'What the link lets them do', value: model.linkRole, options: [...roleOptions] },
                onEmit: ({ value }) => ShareMessage.PickedLinkRole({ value }),
              }),
              h.button
                .attr('type', 'button')
                .class(classes(buttonClasses.primarySm, styles.copyLink))
                .attr('data-share', 'copy-link')
                .disabled(model.busy)
                .on('click', ShareMessage.ClickedCopyLink())
                .children(h.span.class(classes(headerChip.icon, iconMasks.link)).attr('aria-hidden', 'true'), 'Copy link'),
            ),
          mintedRow(h, model, 'link'),
          qrView(h, model, 'link'),
        ),
        h.section.class(styles.section).children(
          h.h3.class(styles.label).children('Invite by name'),
          h.form
            .class(styles.invite)
            .attr('data-share', 'invite-row')
            .on('submit', ShareMessage.ClickedInvite())
            .children(
              h.input
                .class(styles.field)
                .attr('type', 'text')
                .attr('data-share', 'invite-name')
                .attr('placeholder', 'Name')
                .attr('aria-label', 'Name of the person to invite')
                .attr('maxlength', '60')
                .value(model.inviteName)
                .on('input', ({ value }) => ShareMessage.TypedName({ value })),
              SelectField(h, {
                key: 'invite-role',
                props: { id: 'share-invite-role', label: 'Role of the person invited', value: model.inviteRole, options: [...roleOptions] },
                onEmit: ({ value }) => ShareMessage.PickedInviteRole({ value }),
              }),
              h.button
                .attr('type', 'submit')
                .class(buttonClasses.secondarySm)
                .attr('data-share', 'invite')
                .disabled(model.busy || model.inviteName.trim() === '')
                .children('Invite'),
            ),
          mintedRow(h, model, 'name'),
          qrView(h, model, 'name'),
        ),
        h.section.class(styles.section).children(
          h.h3.class(styles.label).children('People with access'),
          h.ul.class(styles.list).children(
            access.createdBy === null
              ? null
              : personRow(h, model, { key: access.createdBy, label: ownerName, facts: '', control: h.span.class(styles.fixed).children('Owner') }),
            ...people.map(grant => {
              const label = model.names[grant.participant] ?? grant.participant
              return personRow(h, model, {
                key: grant.participant,
                label,
                facts: grant.until === undefined || grant.until === null ? '' : `Until ${until(model.now, grant.until)} from now`,
                control: grant.rights.includes('manage')
                  ? h.span.class(styles.fixed).children('Manager')
                  : roleSelect(h, {
                      id: grant.participant,
                      label,
                      rights: grant.rights,
                      participant: grant.participant,
                      invite: null,
                      removeLabel: 'Remove access',
                      disabled: model.busy,
                    }),
              })
            }),
            ...guests.map(invite => {
              const label = guestLabel(invite)
              return h.li
                .key(invite.id)
                .class(styles.row)
                .attr('data-share-invite', invite.id)
                .children(
                  h.span.class(styles.tile).attr('aria-hidden', 'true').children(initials(label)),
                  h.span.class(styles.who).children(h.span.class(styles.name).children(label), h.span.class(styles.facts).children(guestFacts(invite))),
                  roleSelect(h, {
                    id: invite.id,
                    label,
                    rights: grantOf(invite),
                    participant: guestPattern(invite.id),
                    invite: invite.id,
                    removeLabel: 'Remove access',
                    disabled: model.busy,
                  }),
                )
            }),
            ...links.map(link =>
              h.li
                .key(link.id)
                .class(styles.row)
                .attr('data-share-invite', link.id)
                .attr('data-share', 'link')
                .children(
                  h.span
                    .class(styles.tile)
                    .attr('aria-hidden', 'true')
                    .children(h.span.class(classes(iconMasks.link, styles.linkTile))),
                  h.span
                    .class(styles.who)
                    .children(
                      h.span.class(styles.name).children('Anyone with the link'),
                      h.span.class(styles.facts).children(`${link.uses} of ${link.maxUses} joined · ends in ${until(model.now, link.expiresAt)}`),
                    ),
                  roleSelect(h, {
                    id: link.id,
                    label: 'Anyone with the link',
                    rights: grantOf(link),
                    participant: guestPattern(link.id),
                    invite: link.id,
                    removeLabel: 'Turn off link',
                    disabled: model.busy,
                  }),
                ),
            ),
          ),
        ),
        h.section.class(styles.section).children(
          h.h3.class(styles.label).attr('id', 'share-policy-label').children("Agent changes in others' turns"),
          h.div
            .class(styles.policy)
            .attr('data-share', 'policy')
            .children(
              SelectField(h, {
                key: 'policy',
                props: {
                  id: 'share-policy',
                  label: "Who must approve agent changes in others' turns",
                  value: access.approvals,
                  options: [...policyOptions],
                  wide: true,
                  disabled: model.busy,
                },
                onEmit: ({ value }) => ShareMessage.PickedPolicy({ value }),
              }),
            ),
        ),
        model.error === '' ? null : h.p.class(styles.error).attr('role', 'alert').children(model.error),
        model.notice === '' ? null : h.p.class(styles.note).attr('data-share', 'notice').attr('role', 'status').children(model.notice),
      ),
    )
}

const decodeRole = Schema.decodeUnknownOption(RoleChoice)
const decodePolicy = Schema.decodeUnknownOption(ApprovalPolicy)

/** The Share button and its sheet, without services: what a scene test drives. */
export const shareComponent = Html.component({ name: 'Share', model: Model, message: ShareMessage, events: IslandEvents }).make({
  init: $ =>
    $.set({
      threadId: '',
      access: null,
      names: {},
      invites: [],
      now: 0,
      open: false,
      busy: false,
      error: '',
      notice: '',
      inviteName: '',
      inviteRole: 'commenter',
      linkTarget: 'anyone',
      linkRole: 'viewer',
      minted: null,
      copied: false,
      qr: '',
      qrOpen: false,
    }).run(LoadShare.make()),
  update: {
    Loaded: ($, { threadId, access, invites, names, now }) => $.evolve({ threadId, access, invites: [...invites], names: { ...names }, now, busy: false }),
    Hidden: $ => $.evolve({ access: null, open: false }),
    Opened: $ => $.evolve({ open: true, error: '', notice: '', minted: null, copied: false, qr: '', qrOpen: false }).run(LoadShare.make()),
    Closed: $ => $.evolve({ open: false, minted: null, qr: '', qrOpen: false }),
    TypedName: ($, { value }) => $.evolve({ inviteName: value }),
    PickedInviteRole: ($, { value }) => {
      const role = decodeRole(value)
      return role._tag === 'Some' ? $.evolve({ inviteRole: role.value }) : $
    },
    ClickedInvite: $ => {
      const name = $.model.inviteName.trim()
      if (name === '' || $.model.busy) return $
      return $.evolve({ busy: true, error: '', notice: '' }).run(
        CreateShareInvite.make({ thread: $.model.threadId, from: 'name', target: 'person', name, role: $.model.inviteRole }),
      )
    },
    // D17: a link for anyone only reads, a link for one person comments, until someone picks the role.
    PickedLinkTarget: ($, { value }) =>
      value === 'person' || value === 'anyone' ? $.evolve({ linkTarget: value, linkRole: value === 'person' ? 'commenter' : 'viewer' }) : $,
    PickedLinkRole: ($, { value }) => {
      const role = decodeRole(value)
      return role._tag === 'Some' ? $.evolve({ linkRole: role.value }) : $
    },
    ClickedCopyLink: $ => {
      if ($.model.busy) return $
      const minted = $.model.minted
      // The link this row made for the same target and role is copied again: one more click never mints one more link.
      if (minted !== null && minted.from === 'link' && minted.target === $.model.linkTarget && minted.role === $.model.linkRole)
        return $.run(CopyShareLink.make({ link: minted.link }))
      return $.evolve({ busy: true, error: '', notice: '' }).run(
        CreateShareInvite.make({ thread: $.model.threadId, from: 'link', target: $.model.linkTarget, name: '', role: $.model.linkRole }),
      )
    },
    // A minted link goes onto the clipboard at once: inviting is one click, Copy is there for a second time.
    Minted: ($, { minted }) =>
      $.evolve({ minted, copied: false, qr: '', qrOpen: false, inviteName: minted.from === 'name' ? '' : $.model.inviteName }).run(
        CopyShareLink.make({ link: minted.link }),
        LoadShare.make(),
      ),
    ToggledQr: $ => {
      if ($.model.minted === null) return $
      if ($.model.qrOpen) return $.evolve({ qrOpen: false })
      return $.model.qr === '' ? $.evolve({ qrOpen: true }).run(MakeShareQr.make({ link: $.model.minted.link })) : $.evolve({ qrOpen: true })
    },
    QrReady: ($, { qr }) => $.evolve({ qr }),
    CopyLink: $ => ($.model.minted === null ? $ : $.run(CopyShareLink.make({ link: $.model.minted.link }))),
    Copied: ($, { copied }) => (copied ? $.evolve({ copied: true }) : $.evolve({ error: 'This browser refused the clipboard: select the link and copy it.' })),
    PickedRole: ($, { participant, label, value, invite }) => {
      if (value === 'remove')
        return $.evolve({ error: '' }).run(
          AskShareChange.make({
            change:
              invite === null
                ? { _tag: 'Unshare', thread: $.model.threadId, participant, label }
                : { _tag: 'Revoke', thread: $.model.threadId, id: invite, label },
          }),
        )
      const role = decodeRole(value)
      if (role._tag === 'None') return $
      return $.evolve({ busy: true, error: '' }).run(
        RunShareChange.make({ change: { _tag: 'Role', thread: $.model.threadId, participant, label, role: role.value } }),
      )
    },
    PickedPolicy: ($, { value }) => {
      const policy = decodePolicy(value)
      if (policy._tag === 'None' || policy.value === $.model.access?.approvals) return $
      return $.evolve({ busy: true, error: '' }).run(RunShareChange.make({ change: { _tag: 'Approvals', thread: $.model.threadId, policy: policy.value } }))
    },
    Asked: ($, { change }) => $.evolve({ error: '' }).run(AskShareChange.make({ change })),
    Confirmed: ($, { change }) => $.evolve({ busy: true }).run(RunShareChange.make({ change })),
    Cancelled: $ => $.evolve({}),
    Changed: ($, { notice }) => $.evolve({ notice }).run(LoadShare.make()),
    ChangeFailed: ($, { message }) => $.evolve({ busy: false, error: message }),
  },
  view: (h, model) => {
    const access = model.access
    if (access === null || !access.rights.includes('manage')) return h.span.attr('data-share', 'none').attr('hidden', '')
    return h.span.children(
      h.button
        .attr('type', 'button')
        .class(headerChip.outlined)
        .attr('data-share', 'open')
        .attr('aria-haspopup', 'dialog')
        .attr('aria-expanded', model.open ? 'true' : 'false')
        .attr('aria-label', 'Share')
        .on('click', ShareMessage.Opened())
        .children(h.span.class(classes(headerChip.icon, iconMasks.users)).attr('aria-hidden', 'true'), h.span.class(headerChip.label).children('Share')),
      model.open ? sheetView(h, model, access) : null,
    )
  },
})

export default {
  component: shareComponent.pipe(
    Component.provide(
      [
        LoadShare.layer,
        CreateShareInvite.layer,
        CopyShareLink.layer,
        MakeShareQr.layer,
        RunShareChange.layer,
        AskShareChange.layer.pipe(Layer.provide(PageDialog.layer)),
      ],
      { local: true },
    ),
  ),
  events: IslandEvents,
} satisfies IslandModule
