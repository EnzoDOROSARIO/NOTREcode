import { Command, Component, UiSchema } from '@effect/ui'
import { Html } from '@effect/ui/html'
import { css } from '@maocode/design/css'
import { ThreadAccess, threadsAccess, threadsUnshare } from '@maocode/members/contracts'
import { participantsResolve } from '@maocode/participants/contracts'
import { IslandEvents, type IslandModule, IslandParams } from '@maocode/web-plugin'
import { askPerson } from '@maocode/web-plugin/ask-person'
import { buttonClasses } from '@maocode/web-plugin/button-classes'
import { KernelClient } from '@maocode/web-plugin/client'
import { classes, phoneTargets } from '@maocode/web-plugin/design'
import { PageDialog } from '@maocode/web-plugin/dialog'
import { describeError } from '@maocode/web-plugin/errors'
import { headerChip } from '@maocode/web-plugin/header-chip'
import { iconMasks } from '@maocode/web-plugin/icons'
import { Effect, Layer, Schema } from 'effect'
import { Invite, invitesList, invitesRevoke } from '../contracts.ts'
import { invitePanel } from '../ui-metadata.ts'

/**
 * Share, in the thread header (multiplayer M8, §8.6): Google Docs' share dialog. Who has access — the creator, each
 * person granted rights with the role those rights add up to — and each live invitation with its guests, every row with
 * Remove behind a confirmation. Removing a person takes their grant (`threads.unshare`); removing a guest or revoking a
 * link (`invites.revoke`) takes the grant first, then ends that invitation's browser sessions, so the guest's next call is
 * refused. Invite opens the invite panel, where links are made. Only a person who may manage the thread sees Share: the
 * button reads `threads.access` and draws nothing without `manage`, or with the members plugin off.
 */

export const ShareChange = Schema.Union([
  Schema.TaggedStruct('Unshare', { thread: Schema.String, participant: Schema.String, label: Schema.String }),
  Schema.TaggedStruct('Revoke', { thread: Schema.String, id: Schema.String, label: Schema.String }),
])
export type ShareChange = typeof ShareChange.Type

export const ShareMessage = UiSchema.TaggedEnum({
  Loaded: { threadId: Schema.String, access: ThreadAccess, invites: Schema.Array(Invite), names: Schema.Record(Schema.String, Schema.String) },
  Hidden: {},
  Failed: { message: Schema.String },
  Opened: {},
  Closed: {},
  Asked: { change: ShareChange },
  Confirmed: { change: ShareChange },
  Cancelled: {},
  Changed: { notice: Schema.String },
  ChangeFailed: { message: Schema.String },
  ClickedInvite: {},
})
export type ShareMessage = typeof ShareMessage.Type

/** Who has access to the panel's thread, and its invitations; a refused read (no members, a guest's page) hides Share. */
export class LoadShare extends Command.Service<LoadShare>()('invites/LoadShare', { args: {}, success: ShareMessage, mode: 'switch' }) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* KernelClient
      const thread = (yield* IslandParams)['threadId'] ?? ''
      return () =>
        thread === ''
          ? Effect.succeed(ShareMessage.Hidden())
          : client.invoke(threadsAccess, { thread }).pipe(
              Effect.flatMap(access => {
                if (!access.rights.includes('manage')) return Effect.succeed(ShareMessage.Loaded({ threadId: thread, access, invites: [], names: {} }))
                const ids = [
                  ...(access.createdBy === null ? [] : [access.createdBy]),
                  ...access.grants.map(grant => grant.participant).filter(id => !isGuestPattern(id)),
                ]
                // Profiles name the people; with the participants plugin off each row keeps its id.
                const names = client.invoke(participantsResolve, { ids }).pipe(
                  Effect.map(answer => Object.fromEntries(answer.profiles.map(profile => [profile.participant, profile.name] as const))),
                  Effect.orElseSucceed((): Record<string, string> => ({})),
                )
                return Effect.all([client.invoke(invitesList, { thread }), names]).pipe(
                  Effect.map(([page, named]) => ShareMessage.Loaded({ threadId: thread, access, invites: page.invites, names: named })),
                )
              }),
              Effect.catch(() => Effect.succeed(ShareMessage.Hidden())),
            )
    }),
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
          title: `Remove ${change.label} from this thread?`,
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

/** The confirmed change; the sheet reads who has access again afterwards. */
export class RunShareChange extends Command.Service<RunShareChange>()('invites/RunShareChange', { args: { change: ShareChange }, success: ShareMessage }) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* KernelClient
      const settled = <A, E>(change: ShareChange, call: Effect.Effect<A, E>) =>
        call.pipe(
          Effect.match({
            onSuccess: () => ShareMessage.Changed({ notice: `Removed ${change.label}.` }),
            onFailure: error => ShareMessage.ChangeFailed({ message: `${describeError(error)}. Try again.` }),
          }),
        )
      return ({ change }: { readonly change: ShareChange }) =>
        change._tag === 'Revoke'
          ? settled(change, client.invoke(invitesRevoke, { id: change.id, confirm: true }))
          : settled(change, client.invoke(threadsUnshare, { thread: change.thread, with: change.participant }))
    }),
  )
}

/** The role a set of rights adds up to, in the share sheet's words (Docs' Viewer / Commenter / Editor). */
const roleOf = (rights: ReadonlyArray<string>): string => {
  if (rights.includes('manage')) return 'Manager'
  if (rights.includes('approve')) return 'Member (can approve)'
  if (rights.includes('queue') || rights.includes('steer')) return 'Member'
  if (rights.includes('comment')) return 'Commenter'
  return 'Viewer'
}

const isGuestPattern = (participant: string) => participant.startsWith('guest:')

/** An invitation's row: its guests' names (or who it is for), and what it lets them do. */
const inviteLabel = (invite: Invite): string => {
  const names = invite.joined.map(guest => guest.name ?? guest.participant)
  if (names.length > 0) return names.join(', ')
  if (invite.target === 'person') return invite.name ?? 'One person'
  return 'Anyone with the link'
}

const inviteFacts = (invite: Invite): string => {
  const role = roleOf(invite.rights)
  if (invite.target === 'anyone') return `${role} · link · ${invite.uses} of ${invite.maxUses} joined`
  return invite.status === 'joined' ? role : `${role} · not joined yet`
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
    gap: 1.5,
    width: '100%',
    maxWidth: '480px',
    maxHeight: '76vh',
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
    phone: { maxHeight: '85vh', borderBottomLeftRadius: 'none', borderBottomRightRadius: 'none', borderBottomWidth: 'none' },
  }),
  head: css.class({ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 1 }),
  title: css.class({ margin: 0, fontSize: 'md', fontWeight: 'medium' }),
  section: css.class({ display: 'flex', flexDirection: 'column', gap: 0.5 }),
  label: css.class({ margin: 0, color: 'fg-muted', fontSize: 'xs', fontWeight: 'medium' }),
  list: css.class({ margin: 0, padding: 0, listStyle: 'none', display: 'flex', flexDirection: 'column' }),
  row: css.class({ display: 'flex', alignItems: 'center', gap: 1, minHeight: '40px', paddingBlock: 0.5, phone: { minHeight: '44px' } }),
  who: css.class({ flex: '1 1 auto', minWidth: 0, display: 'flex', flexDirection: 'column', gap: 0.25 }),
  name: css.class({ fontSize: 'sm', fontWeight: 'medium', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }),
  facts: css.class({ color: 'fg-muted', fontSize: 'xs' }),
  owner: css.class({ color: 'fg-muted', fontSize: 'sm', whiteSpace: 'nowrap' }),
  note: css.class({ margin: 0, color: 'fg-muted', fontSize: 'sm' }),
  error: css.class({ margin: 0, color: 'danger-ink', fontSize: 'sm' }),
  foot: css.class({ display: 'flex', justifyContent: 'flex-end', gap: 1 }),
}

const Model = Schema.Struct({
  threadId: Schema.String,
  access: Schema.NullOr(ThreadAccess),
  /** Profile names by participant id; a person with no profile shows their id. */
  names: Schema.Record(Schema.String, Schema.String),
  invites: Schema.Array(Invite),
  open: Schema.Boolean,
  busy: Schema.Boolean,
  error: Schema.String,
  notice: Schema.String,
})
type Model = typeof Model.Type

const removeButton = (h: Html.H<ShareMessage>, model: Model, change: ShareChange) =>
  h.button
    .attr('type', 'button')
    .class(buttonClasses.dangerGhost)
    .attr('data-share', 'remove')
    .attr('aria-label', `Remove ${change.label}`)
    .attr('disabled', model.busy ? '' : undefined)
    .on('click', ShareMessage.Asked({ change }))
    .children('Remove')

const sheetView = (h: Html.H<ShareMessage>, model: Model, access: typeof ThreadAccess.Type) => {
  const people = access.grants.filter(grant => !isGuestPattern(grant.participant) && grant.participant !== access.createdBy)
  const invites = model.invites.filter(invite => invite.status === 'joined' || invite.status === 'pending')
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
            h.h2.class(styles.title).children('Share this thread'),
            h.button
              .attr('type', 'button')
              .class(buttonClasses.iconSm)
              .attr('data-share', 'close')
              .attr('aria-label', 'Close')
              .on('click', ShareMessage.Closed())
              .children(h.span.class(iconMasks.close).attr('aria-hidden', 'true')),
          ),
        h.section.class(styles.section).children(
          h.h3.class(styles.label).children('People with access'),
          h.ul.class(styles.list).children(
            access.createdBy === null
              ? null
              : h.li
                  .key('owner')
                  .class(styles.row)
                  .attr('data-share-person', access.createdBy)
                  .children(
                    h.span.class(styles.who).children(h.span.class(styles.name).children(model.names[access.createdBy] ?? access.createdBy)),
                    h.span.class(styles.owner).children('Owner'),
                  ),
            ...people.map(grant =>
              h.li
                .key(grant.participant)
                .class(styles.row)
                .attr('data-share-person', grant.participant)
                .children(
                  h.span
                    .class(styles.who)
                    .children(
                      h.span.class(styles.name).children(model.names[grant.participant] ?? grant.participant),
                      h.span.class(styles.facts).children(roleOf(grant.rights)),
                    ),
                  removeButton(h, model, {
                    _tag: 'Unshare',
                    thread: model.threadId,
                    participant: grant.participant,
                    label: model.names[grant.participant] ?? grant.participant,
                  }),
                ),
            ),
          ),
        ),
        h.section.class(styles.section).children(
          h.h3.class(styles.label).children('Guests and links'),
          invites.length === 0
            ? h.p.class(styles.note).attr('data-share', 'no-invites').children('No invitation yet')
            : h.ul.class(styles.list).children(
                ...invites.map(invite =>
                  h.li
                    .key(invite.id)
                    .class(styles.row)
                    .attr('data-share-invite', invite.id)
                    .children(
                      h.span
                        .class(styles.who)
                        .children(h.span.class(styles.name).children(inviteLabel(invite)), h.span.class(styles.facts).children(inviteFacts(invite))),
                      removeButton(h, model, { _tag: 'Revoke', thread: model.threadId, id: invite.id, label: inviteLabel(invite) }),
                    ),
                ),
              ),
        ),
        model.error === '' ? null : h.p.class(styles.error).attr('role', 'alert').children(model.error),
        model.notice === '' ? null : h.p.class(styles.note).attr('data-share', 'notice').attr('role', 'status').children(model.notice),
        h.div
          .class(styles.foot)
          .children(
            h.button
              .attr('type', 'button')
              .class(buttonClasses.primary)
              .attr('data-share', 'invite')
              .on('click', ShareMessage.ClickedInvite())
              .children('Invite people'),
          ),
      ),
    )
}

/** The Share button and its sheet, without services: what a scene test drives. */
export const shareComponent = Html.component({ name: 'Share', model: Model, message: ShareMessage, events: IslandEvents }).make({
  init: $ => $.set({ threadId: '', access: null, names: {}, invites: [], open: false, busy: false, error: '', notice: '' }).run(LoadShare.make()),
  update: {
    Loaded: ($, { threadId, access, invites, names }) => $.evolve({ threadId, access, invites: [...invites], names: { ...names }, busy: false }),
    Hidden: $ => $.evolve({ access: null, open: false }),
    Failed: ($, { message }) => $.evolve({ error: message }),
    Opened: $ => $.evolve({ open: true, error: '', notice: '' }).run(LoadShare.make()),
    Closed: $ => $.evolve({ open: false }),
    Asked: ($, { change }) => $.evolve({ error: '' }).run(AskShareChange.make({ change })),
    Confirmed: ($, { change }) => $.evolve({ busy: true }).run(RunShareChange.make({ change })),
    Cancelled: $ => $.evolve({}),
    Changed: ($, { notice }) => $.evolve({ notice }).run(LoadShare.make()),
    ChangeFailed: ($, { message }) => $.evolve({ busy: false, error: message }),
    ClickedInvite: $ => $.evolve({ open: false }).emit(IslandEvents.OpenPanel({ kind: invitePanel.id, params: { threadId: $.model.threadId } })),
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
    Component.provide([LoadShare.layer, RunShareChange.layer, AskShareChange.layer.pipe(Layer.provide(PageDialog.layer))], { local: true }),
  ),
  events: IslandEvents,
} satisfies IslandModule
