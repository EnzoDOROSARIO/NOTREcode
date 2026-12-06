import { Command, Component, UiSchema } from '@effect/ui'
import { Html } from '@effect/ui/html'
import { Button } from '@effect/ui-kit'
import { defaultInviteRole, Invite as InviteRow, InviteRole, InviteTarget, invitesCreate, invitesList, invitesRevoke } from '../contracts.ts'
import { Effect, Layer, Option, Schema } from 'effect'
import { classes, phoneTargets } from '@maocode/web-plugin/design'
import { panelClasses, panelIcons, PanelParts } from '@maocode/web-plugin/panel'
import { css } from '@maocode/design/css'
import { IslandEvents, type IslandModule, IslandParams } from '@maocode/web-plugin'
import { ThreadId, islandParams } from '@maocode/web-plugin/island-params'
import { describeError } from '@maocode/web-plugin/errors'
import { KernelClient } from '@maocode/web-plugin/client'
import { askPerson } from '@maocode/web-plugin/ask-person'
import { PageDialog } from '@maocode/web-plugin/dialog'
import { buttonClasses } from '@maocode/web-plugin/button-classes'

/**
 * The Invite panel (plans/04-federation-multiplayer.md C6): the thread's invitations, and the sheet that makes one — one person or
 * anyone with the link, as a viewer, a commenter or a member who may also approve; the role follows the target until
 * the person picks one (D17). `invites.create` returns the browser link, shown
 * with Copy and a QR code; `invites.list` names who joined, and `invites.revoke` sits behind a confirmation. When no
 * browser-reachable URL exists the operation's hint names the three fixes, and the form stays: never a dead end.
 *
 * An Effect UI island (`effect-ui/island.ts`) on the shell's island registry (`effect-ui/islands.ts`): the palette's
 * "Invite people to this thread" opens it for the focused thread, and its `threadId` is a panel param, so two threads'
 * panels read their own invitations.
 */

export const InviteMessage = UiSchema.TaggedEnum({
  Loaded: { threadId: Schema.String, invites: Schema.Array(InviteRow) },
  Failed: { threadId: Schema.String, message: Schema.String },
  OpenedSheet: {},
  ClosedSheet: {},
  PickedRole: { role: InviteRole },
  ToggledApprove: {},
  PickedTarget: { target: InviteTarget },
  TypedName: { value: Schema.String },
  ClickedCreate: {},
  Created: { invite: InviteRow, link: Schema.String, warnings: Schema.Array(Schema.String), qr: Schema.String },
  CreateFailed: { message: Schema.String, hint: Schema.NullOr(Schema.String) },
  ClickedCopy: { link: Schema.String },
  Copied: {},
  CopyFailed: { message: Schema.String },
  ClickedRevoke: { id: Schema.String },
  CancelledRevoke: {},
  /** The panel was opened without its `threadId` param: its one line is the hint that names it. */
  Refused: { hint: Schema.String },
  ConfirmedRevoke: { id: Schema.String },
  Revoked: { invite: InviteRow },
  RevokeFailed: { message: Schema.String },
})

/** The row's status in the user's words. */
const stateLabels = { pending: 'Pending', joined: 'Joined', revoked: 'Revoked', expired: 'Expired' } as const

/** A failed operation's own message, with the recovery hint kept apart so the sheet can show it under the form. */
const failureOf = (error: unknown) => {
  const decoded = Schema.decodeUnknownOption(
    Schema.Struct({
      _tag: Schema.String,
      message: Schema.optionalKey(Schema.String),
      reason: Schema.optionalKey(Schema.String),
      hint: Schema.optionalKey(Schema.String),
    }),
  )(error)
  if (Option.isNone(decoded)) return { message: describeError(error), hint: null }
  const detail = decoded.value
  return { message: `${detail._tag}: ${detail.message ?? detail.reason ?? 'failed'}`, hint: detail.hint ?? null }
}

/** The parameters this panel reads: the thread whose invitations they are. */
const ThreadParams = Schema.Struct({ threadId: ThreadId })

/** The thread's invitations, newest first: the panel's `threadId` param is the thread it reads. */
export class LoadInvites extends Command.Service<LoadInvites>()('invite-island/LoadInvites', {
  args: {},
  success: InviteMessage,
  mode: 'switch',
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* KernelClient
      // The panel's params are fixed when its host builds this layer: the panel is refused here, not retried later.
      const params = yield* IslandParams
      return () =>
        islandParams(ThreadParams).pipe(
          Effect.provideService(IslandParams, params),
          Effect.flatMap(({ threadId }) =>
            client.invoke(invitesList, { thread: threadId }).pipe(
              Effect.match({
                onSuccess: page => InviteMessage.Loaded({ threadId, invites: page.invites }),
                onFailure: error => InviteMessage.Failed({ threadId, message: describeError(error) }),
              }),
            ),
          ),
          Effect.catchTag('maocode/web/IslandParamsInvalid', error => Effect.succeed(InviteMessage.Refused({ hint: error.hint }))),
        )
    }),
  )
}

/** `invites.create`: the link, its QR code and what a person must fix before it works. */
export class CreateInvite extends Command.Service<CreateInvite>()('invite-island/CreateInvite', {
  args: {
    thread: Schema.String,
    role: InviteRole,
    target: InviteTarget,
    name: Schema.optionalKey(Schema.String),
    approve: Schema.Boolean,
  },
  success: InviteMessage,
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* KernelClient
      return (args: {
        readonly thread: string
        readonly role: InviteRole
        readonly target: InviteTarget
        readonly name?: string
        readonly approve: boolean
      }) => {
        const input = { thread: args.thread, role: args.role, target: args.target, approve: args.approve }
        return client.invoke(invitesCreate, args.name === undefined ? input : { ...input, name: args.name }).pipe(
          Effect.flatMap(created =>
            Effect.promise(() => import('uqr')).pipe(
              Effect.map(qr =>
                InviteMessage.Created({
                  invite: created.invite,
                  link: created.link,
                  warnings: [...created.warnings],
                  qr: qr.renderUnicodeCompact(created.link, { border: 2 }),
                }),
              ),
            ),
          ),
          Effect.match({ onSuccess: message => message, onFailure: error => InviteMessage.CreateFailed(failureOf(error)) }),
        )
      }
    }),
  )
}

/** Revoke asks a person first, in the page dialog: every browser the invitation let in loses the thread. */
export class AskRevoke extends Command.Service<AskRevoke>()('invite-island/AskRevoke', {
  args: { id: Schema.String },
  success: InviteMessage,
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const dialogs = yield* PageDialog
      return ({ id }: { readonly id: string }) =>
        askPerson<typeof InviteMessage.Type>(dialogs, {
          plugin: 'invites',
          title: 'Revoke this invite?',
          body: 'Every browser it let in loses this thread.',
          confirmLabel: 'Revoke',
          tone: 'danger',
          yes: InviteMessage.ConfirmedRevoke({ id }),
          no: InviteMessage.CancelledRevoke(),
          busy: message => InviteMessage.RevokeFailed({ message }),
        })
    }),
  )
}

/** `invites.revoke`: access goes first on the server; the row it returns says `revoked`. */
export class RevokeInvite extends Command.Service<RevokeInvite>()('invite-island/RevokeInvite', {
  args: { id: Schema.String, thread: Schema.String },
  success: InviteMessage,
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* KernelClient
      return ({ id }: { readonly id: string }) =>
        client.invoke(invitesRevoke, { id, confirm: true }).pipe(
          Effect.match({
            onSuccess: invite => InviteMessage.Revoked({ invite }),
            onFailure: error => InviteMessage.RevokeFailed({ message: describeError(error) }),
          }),
        )
    }),
  )
}

/** The pre-clipboard path, which is all a page served over plain HTTP from a phone or LAN address has. */
const legacyCopy = (text: string): boolean => {
  const area = document.createElement('textarea')
  area.value = text
  area.setAttribute('readonly', '')
  area.style.position = 'fixed'
  area.style.opacity = '0'
  document.body.append(area)
  area.select()
  const copied = document.execCommand('copy')
  area.remove()
  return copied
}

/** The link onto the clipboard; both paths are tried, and the field stays selectable when neither works. */
const copyText = (text: string): Effect.Effect<boolean> =>
  Effect.suspend((): Effect.Effect<boolean> => {
    // SAFETY: `navigator.clipboard` is missing outside a secure context, which the `undefined` branch below handles.
    // oxlint-disable-next-line maocode/no-secure-context-api -- guarded: a page without a secure context takes the textarea fallback below
    const clipboard = navigator.clipboard as Clipboard | undefined
    if (clipboard === undefined) return Effect.sync(() => legacyCopy(text))
    return Effect.tryPromise(() => clipboard.writeText(text).then(() => true)).pipe(Effect.catch(() => Effect.succeed(legacyCopy(text))))
  })

/** `Copy`: the link on the clipboard, or the field to select by hand when the browser refuses both paths. */
export class CopyLink extends Command.Service<CopyLink>()('invite-island/CopyLink', {
  args: { link: Schema.String },
  success: InviteMessage,
}) {
  static readonly layer = this.toLayer(
    Effect.succeed(({ link }: { readonly link: string }) =>
      copyText(link).pipe(
        Effect.flatMap(copied =>
          Effect.succeed(
            copied ? InviteMessage.Copied() : InviteMessage.CopyFailed({ message: 'This browser refused the clipboard: select the link and copy it.' }),
          ),
        ),
      ),
    ),
  )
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
    maxWidth: '480px',
    maxHeight: '90vh',
    overflowY: 'auto',
    padding: 2.5,
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: 'border-strong',
    borderRadius: 'lg',
    backgroundColor: 'bg-raised',
    boxShadow: 'popover',
    phone: {
      maxHeight: '85vh',
      borderTopLeftRadius: 'lg',
      borderTopRightRadius: 'lg',
      borderBottomLeftRadius: 'none',
      borderBottomRightRadius: 'none',
      borderBottomWidth: 'none',
    },
  }),
  head: css.class({ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 1.5 }),
  title: css.class({ margin: 0, fontSize: 'md', fontWeight: 'medium' }),
  field: css.class({ display: 'flex', flexDirection: 'column', gap: 0.75 }),
  label: css.class({ color: 'fg-muted', fontSize: 'sm' }),
  segmented: css.class({ display: 'flex', flexWrap: 'wrap', gap: 1 }),
  /** The chosen half of a segmented control: a secondary button that states its selection instead of only reporting it. */
  chosen: css.class({
    '&[aria-pressed="true"]': { backgroundColor: 'accent-subtle', color: 'accent-ink', borderColor: 'accent' },
  }),
  check: css.class({ display: 'flex', alignItems: 'center', gap: 1, fontSize: 'sm' }),
  actions: css.class({ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 1 }),
  link: css.class({ display: 'flex', flexWrap: 'wrap', gap: 1, '& input': { flex: '1 1 16rem', minWidth: 0 } }),
  linkField: css.class({
    flex: '1 1 16rem',
    minWidth: 0,
    paddingInline: 1,
    paddingBlock: 0.75,
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: 'border',
    borderRadius: 'md',
    backgroundColor: 'bg',
    color: 'fg',
    fontFamily: 'mono',
    fontSize: 'xs',
  }),
  // Half-block glyphs must be small to keep the code scannable at a phone's width: 6 px per module still renders
  // crisp, where the text scale's 12 px made the sheet taller than the viewport.
  qr: css.class({ margin: 0, alignSelf: 'center', fontFamily: 'mono', lineHeight: 'none', color: 'fg', $raw: { fontSize: '6px' } }),
  warnings: css.class({ margin: 0, paddingLeft: 3, color: 'warning-ink', fontSize: 'sm' }),
  hint: css.class({ margin: 0, color: 'fg-muted', fontSize: 'sm' }),
  list: css.class({ margin: 0, padding: 0, listStyle: 'none', borderWidth: '1px', borderStyle: 'solid', borderColor: 'border', borderRadius: 'lg' }),
  row: css.class({
    display: 'flex',
    flexDirection: 'column',
    gap: 1,
    paddingBlock: 1.5,
    paddingInline: 1.75,
    '& + &': { borderTopWidth: '1px', borderTopStyle: 'solid', borderTopColor: 'border' },
  }),
  rowHead: css.class({ display: 'flex', flexWrap: 'wrap', alignItems: 'baseline', justifyContent: 'space-between', gap: 1 }),
  facts: css.class({ fontSize: 'sm', overflowWrap: 'anywhere' }),
  state: css.class({
    display: 'inline-flex',
    alignItems: 'center',
    height: '20px',
    paddingInline: 0.75,
    borderRadius: 'sm',
    backgroundColor: 'bg-muted',
    color: 'fg-muted',
    fontSize: 'xs',
    fontWeight: 'medium',
    lineHeight: 'none',
  }),
  joined: css.class({ margin: 0, color: 'fg-muted', fontSize: 'sm' }),
  expiry: css.class({ color: 'fg-subtle', fontSize: 'xs', fontVariantNumeric: 'tabular-nums' }),
}

const InviteModel = Schema.Struct({
  threadId: Schema.String,
  invites: Schema.Array(InviteRow),
  loaded: Schema.Boolean,
  open: Schema.Boolean,
  role: InviteRole,
  /** The person picked the role: until then it follows the target (D17: one person comments, a link only reads). */
  rolePicked: Schema.Boolean,
  target: InviteTarget,
  approve: Schema.Boolean,
  name: Schema.String,
  creating: Schema.Boolean,
  created: Schema.NullOr(Schema.Struct({ invite: InviteRow, link: Schema.String, warnings: Schema.Array(Schema.String), qr: Schema.String })),
  copied: Schema.Boolean,
  revoking: Schema.NullOr(Schema.String),
  error: Schema.String,
  hint: Schema.NullOr(Schema.String),
  notice: Schema.String,
  /** The hint of the refusal a panel opened without its `threadId` param draws, `''` while it has one. */
  refusal: Schema.String,
})

type InviteModel = typeof InviteModel.Type

/** What a create asks for: the name only for a one-person invitation that named someone. */
const createArgs = (model: InviteModel) => {
  const args = { thread: model.threadId, role: model.role, target: model.target, approve: model.role === 'member' && model.approve }
  return model.target === 'person' && model.name.trim() !== '' ? { ...args, name: model.name.trim() } : args
}

const InviteDef = Html.component({ name: 'Invite', model: InviteModel, message: InviteMessage, events: IslandEvents })

/** `2026-11-27 14:25 UTC`: one invitation's moment, the same in every reader's browser. */
const moment = (at: number): string => `${new Date(at).toISOString().slice(0, 16).replace('T', ' ')} UTC`

/** Who signed in through one invitation, by the name it shows: the row's one line. */
const joinedLine = (invite: InviteRow): string => {
  if (invite.joined.length === 0) return 'Nobody joined yet'
  return `Joined: ${invite.joined.map(guest => guest.name ?? guest.participant).join(', ')}`
}

const roleLabels = { viewer: 'Viewer', commenter: 'Commenter', member: 'Member' } as const

/** The row's facts in the user's words: the role, the target and what it names or how much of its cap it used. */
const factsOf = (invite: InviteRow): string => {
  const role = invite.role === 'member' ? (invite.rights.includes('approve') ? 'Member (can approve)' : 'Member') : roleLabels[invite.role]
  const target =
    invite.target === 'person' ? (invite.name === null ? 'one person' : `one person · ${invite.name}`) : `${invite.uses} of ${invite.maxUses} joined`
  return `${role} · ${target}`
}

const rowView = InviteDef.fragment((h, model: InviteModel, row: InviteRow) =>
  h.li
    .key(row.id)
    .attr('data-invite-row', row.id)
    .attr('data-invite-status', row.status)
    .class(styles.row)
    .children(
      h.div
        .class(styles.rowHead)
        .children(
          h.span.class(styles.facts).children(factsOf(row)),
          h.span.attr('data-invite-state', row.status).class(styles.state).children(stateLabels[row.status]),
        ),
      h.p.attr('data-invite-joined', '').class(styles.joined).children(joinedLine(row)),
      h.span
        .attr('data-invite-expiry', '')
        .class(styles.expiry)
        .children(`Until ${moment(row.expiresAt)}`),
      row.status === 'revoked'
        ? []
        : h.div.class(styles.actions).children(
            Button(h, { props: { type: 'button', disabled: model.revoking === row.id }, onPress: InviteMessage.ClickedRevoke({ id: row.id }) })
              .attr('data-invite', 'revoke')
              .class(buttonClasses.dangerGhost)
              .children('Revoke'),
          ),
    ),
)

const sheetView = InviteDef.fragment((h, model: InviteModel) => {
  const created = model.created
  return h.div
    .attr('data-invite-sheet', '')
    .attr('role', 'dialog')
    .attr('aria-modal', 'true')
    .attr('aria-label', 'Invite people to this thread')
    .class(styles.layer)
    .children(
      h.div.class(styles.backdrop).on('click', InviteMessage.ClosedSheet()),
      h.div.class(classes(styles.sheet, phoneTargets)).children(
        h.div.class(styles.head).children(
          h.h2.class(styles.title).children('Invite people'),
          Button(h, { props: { type: 'button' }, onPress: InviteMessage.ClosedSheet() })
            .attr('data-invite', 'close')
            .attr('aria-label', 'Close')
            .class(buttonClasses.ghostSm)
            .children('Close'),
        ),
        created === null
          ? h.div.class(styles.field).children(
              h.span.class(styles.label).children('Role'),
              h.div.class(styles.segmented).children(
                ...InviteRole.literals.map(role =>
                  Button(h, { props: { type: 'button' }, onPress: InviteMessage.PickedRole({ role }) })
                    .attr('data-invite-role', role)
                    .attr('aria-pressed', String(model.role === role))
                    .class(classes(buttonClasses.secondarySm, styles.chosen))
                    .children(roleLabels[role]),
                ),
              ),
            )
          : [],
        created === null && model.role === 'member'
          ? h.label
              .class(styles.check)
              .children(
                h.input
                  .attr('type', 'checkbox')
                  .attr('id', 'invite-approve')
                  .attr('data-invite-approve', '')
                  .checked(model.approve)
                  .on('click', InviteMessage.ToggledApprove()),
                'Can approve',
              )
          : [],
        created === null
          ? h.div.class(styles.field).children(
              h.span.class(styles.label).children('Target'),
              h.div.class(styles.segmented).children(
                Button(h, { props: { type: 'button' }, onPress: InviteMessage.PickedTarget({ target: 'person' }) })
                  .attr('data-invite-target', 'person')
                  .attr('aria-pressed', String(model.target === 'person'))
                  .class(classes(buttonClasses.secondarySm, styles.chosen))
                  .children('One person'),
                Button(h, { props: { type: 'button' }, onPress: InviteMessage.PickedTarget({ target: 'anyone' }) })
                  .attr('data-invite-target', 'anyone')
                  .attr('aria-pressed', String(model.target === 'anyone'))
                  .class(classes(buttonClasses.secondarySm, styles.chosen))
                  .children('Anyone with the link'),
              ),
            )
          : [],
        created === null && model.target === 'person'
          ? h.label.class(styles.field).children(
              'Name',
              h.input
                .attr('id', 'invite-name')
                .attr('type', 'text')
                .attr('placeholder', 'Bea')
                .value(model.name)
                .on('input', ({ value }) => InviteMessage.TypedName({ value })),
            )
          : [],
        created === null
          ? h.div.class(styles.actions).children(
              Button(h, { props: { type: 'button', disabled: model.creating }, onPress: InviteMessage.ClickedCreate() })
                .attr('data-invite', 'create')
                .class(buttonClasses.primary)
                .children('Create link'),
            )
          : [],
        model.error === '' ? [] : h.p.attr('role', 'alert').class(panelClasses.error).children(model.error),
        model.hint === null ? [] : h.p.attr('data-invite-hint', '').class(styles.hint).children(model.hint),
        created === null
          ? []
          : h.div
              .attr('data-invite-created', '')
              .class(styles.field)
              .children(
                h.div.class(styles.link).children(
                  h.input
                    .attr('data-invite', 'link')
                    .attr('id', 'invite-link')
                    .attr('type', 'text')
                    .attr('readonly', '')
                    .attr('aria-label', 'Invitation link')
                    .class(styles.linkField)
                    .value(created.link),
                  Button(h, { props: { type: 'button' }, onPress: InviteMessage.ClickedCopy({ link: created.link }) })
                    .attr('data-invite', 'copy')
                    .class(buttonClasses.secondary)
                    .children(model.copied ? 'Copied' : 'Copy'),
                ),
                h.pre.attr('data-invite-qr', '').attr('role', 'img').attr('aria-label', 'QR code of the invitation link').class(styles.qr).children(created.qr),
                created.warnings.length === 0
                  ? []
                  : h.ul.class(styles.warnings).children(...created.warnings.map(warning => h.li.key(warning).children(warning))),
              ),
      ),
    )
})

export const InviteNoDeps = InviteDef.make({
  init: $ =>
    $.set({
      threadId: '',
      invites: [],
      loaded: false,
      open: false,
      role: defaultInviteRole('person'),
      rolePicked: false,
      target: 'person',
      approve: false,
      name: '',
      creating: false,
      created: null,
      copied: false,
      revoking: null,
      error: '',
      hint: null,
      notice: '',
      refusal: '',
    }).run(LoadInvites.make()),
  update: {
    Loaded: ($, { threadId, invites }) => $.evolve({ threadId, invites: [...invites], loaded: true, error: '' }),
    Refused: ($, { hint }) => $.evolve({ threadId: '', invites: [], loaded: false, refusal: hint, error: '', hint: null }),
    Failed: ($, { threadId, message }) => $.evolve({ threadId, loaded: true, error: message }),
    OpenedSheet: $ => $.evolve({ open: true, created: null, copied: false, error: '', hint: null, notice: '' }),
    ClosedSheet: $ => $.evolve({ open: false }),
    PickedRole: ($, { role }) => $.evolve({ role, rolePicked: true, approve: role === 'member' ? $.model.approve : false }),
    ToggledApprove: $ => $.evolve({ approve: !$.model.approve }),
    PickedTarget: ($, { target }) => {
      const name = target === 'anyone' ? '' : $.model.name
      return $.model.rolePicked ? $.evolve({ target, name }) : $.evolve({ target, name, role: defaultInviteRole(target), approve: false })
    },
    TypedName: ($, { value }) => $.evolve({ name: value }),
    ClickedCreate: $ => $.evolve({ creating: true, error: '', hint: null }).run(CreateInvite.make(createArgs($.model))),
    Created: ($, { invite, link, warnings, qr }) =>
      $.evolve({
        creating: false,
        created: { invite, link, warnings: [...warnings], qr },
        copied: false,
        error: '',
        hint: null,
        invites: [invite, ...$.model.invites],
      }),
    CreateFailed: ($, { message, hint }) => $.evolve({ creating: false, error: message, hint }),
    ClickedCopy: ($, { link }) => $.evolve({ copied: false, error: '', hint: null }).run(CopyLink.make({ link })),
    Copied: $ => $.evolve({ copied: true }),
    CopyFailed: ($, { message }) => $.evolve({ error: message, hint: null }),
    ClickedRevoke: ($, { id }) => $.evolve({}).run(AskRevoke.make({ id })),
    CancelledRevoke: $ => $.evolve({}),
    ConfirmedRevoke: ($, { id }) => $.evolve({ revoking: id, error: '' }).run(RevokeInvite.make({ id, thread: $.model.threadId })),
    Revoked: ($, { invite }) => $.evolve({ revoking: null, notice: 'Revoked.', invites: $.model.invites.map(row => (row.id === invite.id ? invite : row)) }),
    RevokeFailed: ($, { message }) => $.evolve({ revoking: null, error: message }),
  },
  view: (h, model) => {
    const panel = h.section
      .attr('data-invites-panel', '')
      .attr('aria-busy', String(!model.loaded || model.creating || model.revoking !== null))
      .attr('data-panel-page', '')
      .class(panelClasses.pageLane)
    if (model.threadId === '')
      return panel.children(
        h.p
          .attr('data-invite-empty', '')
          .class(panelClasses.note)
          .children(model.refusal === '' ? 'Open a thread to invite people into it.' : model.refusal),
      )
    return panel.children(
      PanelParts.header(h, {
        title: 'Invites',
        count: model.loaded ? model.invites.length : undefined,
        subtitle: 'Links that let someone join this thread, and who used each.',
        actions: [
          Button(h, { props: { type: 'button' }, onPress: InviteMessage.OpenedSheet() })
            .attr('data-invite', 'open')
            .attr('aria-expanded', String(model.open))
            .class(buttonClasses.primary)
            .children('Invite'),
        ],
      }),
      model.error === '' ? [] : h.p.attr('role', 'alert').class(panelClasses.error).children(model.error),
      model.notice === '' ? [] : h.p.attr('role', 'status').class(panelClasses.note).children(model.notice),
      model.open ? sheetView(h, model) : [],
      !model.loaded
        ? []
        : model.invites.length === 0
          ? h.div.attr('data-invite-none', '').children(PanelParts.empty(h, { icon: panelIcons.users, title: 'No invitation yet.' }))
          : h.ul
              .attr('data-invite-list', '')
              .class(styles.list)
              .children(...model.invites.map(row => rowView(h, model, row))),
    )
  },
})

/** What the panel tells the shell: the one upward event an island has (`effect-ui/island.ts`). */
export const InviteEvents = IslandEvents

/** Invitations on Effect UI: its Commands read and write through the page's connection, provided by the island. */
export const Invite = InviteNoDeps.pipe(
  Component.provide([LoadInvites.layer, CreateInvite.layer, RevokeInvite.layer, CopyLink.layer, AskRevoke.layer.pipe(Layer.provide(PageDialog.layer))], {
    local: true,
  }),
)

export default { component: Invite, events: InviteEvents } satisfies IslandModule
