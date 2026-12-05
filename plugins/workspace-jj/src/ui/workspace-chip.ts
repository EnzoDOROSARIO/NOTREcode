import { Command, Component, Subscription, UiSchema } from '@effect/ui'
import { Html } from '@effect/ui/html'
import { Menu } from '@effect/ui-kit'
import { css } from '@maocode/design/css'
import { IslandEvents, type IslandModule, IslandParams } from '@maocode/web-plugin'
import { askPerson } from '@maocode/web-plugin/ask-person'
import { PageDialog } from '@maocode/web-plugin/dialog'
import { headerChip } from '@maocode/web-plugin/header-chip'
import { KernelClient } from '@maocode/web-plugin/client'
import { describeError } from '@maocode/web-plugin/errors'
import { messagesWatch } from '@maocode/threads/contracts'
import { Effect, Layer, Schema, Stream } from 'effect'
import { workspacesIntegrate, workspacesStatus } from '../contracts.ts'

/**
 * DSH's workspace chip in the main view's top bar (owner round 4, r4-img8): where the focused thread works, as
 * "Own workspace · 2 to land ⌄". And, since owner r19 item 3, the Land button beside it: "↑ 2 to land", which runs
 * `workspaces.integrate` behind its own confirmation — the same write, dialog and words the Workspaces panel uses (one
 * concern, one system). A thread with no workspace of its own (it works in the project) shows nothing: the meter line
 * under the composer says so.
 */

const Where = Schema.Struct({
  name: Schema.String,
  base: Schema.String,
  ahead: Schema.Number,
  vcs: Schema.String,
  /** The revisions above the base with changes, newest first: what the Land confirmation lists. */
  revisions: Schema.Array(Schema.Struct({ changeId: Schema.String, description: Schema.String })),
})
type Where = typeof Where.Type

export const Message = UiSchema.TaggedEnum({
  Refreshed: {},
  Loaded: { thread: Schema.String, where: Schema.NullOr(Where) },
  Toggled: { open: Schema.Boolean },
  Picked: { value: Schema.String },
  /** A press on Land, or its menu row: the person confirms first. */
  ClickedLand: {},
  Cancelled: {},
  Confirmed: {},
  /** What `workspaces.integrate` answered: the base it moved, the conflicts it left, why it did neither. */
  Landed: {
    base: Schema.String,
    revisions: Schema.Array(Schema.String),
    conflicts: Schema.Array(Schema.String),
    baseAdvanced: Schema.Boolean,
    upToDate: Schema.Boolean,
    note: Schema.NullOr(Schema.String),
  },
  Failed: { message: Schema.String },
})

/** The thread's workspace, or `null` when it has none (`workspaces.status` refuses a thread without one). */
export class Load extends Command.Service<Load>()('workspace-chip/Load', { args: {}, success: Message, mode: 'switch' }) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* KernelClient
      const threadId = (yield* IslandParams).threadId ?? ''
      return () =>
        threadId === ''
          ? Effect.succeed(Message.Loaded({ thread: '', where: null }))
          : client.invoke(workspacesStatus, { thread: threadId }).pipe(
              Effect.map(status => {
                const ahead = status.revisions.filter(revision => !revision.empty)
                return Message.Loaded({
                  thread: threadId,
                  where: {
                    name: status.workspace.name,
                    base: status.workspace.base,
                    ahead: ahead.length,
                    vcs: status.workspace.vcs,
                    revisions: ahead.map(revision => ({ changeId: revision.changeId, description: revision.description })),
                  },
                })
              }),
              Effect.orElseSucceed(() => Message.Loaded({ thread: threadId, where: null })),
            )
    }),
  )
}

/** Land asks first: a person answers in the page dialog, the way the Workspaces panel's Integrate does. */
export class AskConfirm extends Command.Service<AskConfirm>()('workspace-chip/AskConfirm', {
  args: { title: Schema.String, body: Schema.String, confirmLabel: Schema.String },
  success: Message,
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const dialogs = yield* PageDialog
      return ({ title, body, confirmLabel }: { readonly title: string; readonly body: string; readonly confirmLabel: string }) =>
        askPerson<typeof Message.Type>(dialogs, {
          plugin: 'workspace-jj',
          title,
          body,
          confirmLabel,
          tone: 'primary',
          yes: Message.Confirmed(),
          no: Message.Cancelled(),
          busy: message => Message.Failed({ message }),
        })
    }),
  )
}

/** `workspaces.integrate`: rebases the workspace's revisions onto its base, then moves it; the chip reads again after. */
export class Land extends Command.Service<Land>()('workspace-chip/Land', { args: { thread: Schema.String }, success: Message }) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* KernelClient
      return ({ thread }: { readonly thread: string }) =>
        client.invoke(workspacesIntegrate, { thread }).pipe(
          Effect.match({
            onSuccess: integrated =>
              Message.Landed({
                base: integrated.base,
                revisions: integrated.revisions.map(revision => revision.changeId),
                conflicts: integrated.conflicts.map(revision => revision.changeId),
                baseAdvanced: integrated.baseAdvanced,
                upToDate: integrated.upToDate,
                note: integrated.note,
              }),
            onFailure: error => Message.Failed({ message: describeError(error) }),
          }),
        )
    }),
  )
}

/** DSH's workspace mark: a folder with a branch. */
const workspaceIcon = css.class({
  maskImage: `url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24' fill='none' stroke='black' stroke-width='2' stroke-linecap='round' stroke-linejoin='round'%3E%3Cpath d='M9 20H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h3.9a2 2 0 0 1 1.69.9l.81 1.2a2 2 0 0 0 1.67.9H20a2 2 0 0 1 2 2v5'/%3E%3Ccircle cx='13' cy='12' r='2'/%3E%3Cpath d='M18 19c-2.8 0-5-2.2-5-5v8'/%3E%3Ccircle cx='20' cy='19' r='2'/%3E%3C/svg%3E")`,
})

/** Land's mark: an arrow going up into a line (DSH's "to land" arrow). */
const landIcon = css.class({
  maskImage: `url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24' fill='none' stroke='black' stroke-width='2' stroke-linecap='round' stroke-linejoin='round'%3E%3Cpath d='M12 19V5'/%3E%3Cpath d='m5 12 7-7 7 7'/%3E%3C/svg%3E")`,
})

const styles = {
  /** The chip and its Land button: one quiet pair at the bar's end. */
  group: css.class({ display: 'inline-flex', alignItems: 'center', gap: 0.5 }),
}

const Model = Schema.Struct({
  thread: Schema.String,
  where: Schema.NullOr(Where),
  loaded: Schema.Boolean,
  open: Schema.Boolean,
  /** A Land confirmation is open: nothing moves until the person answers. */
  pending: Schema.Boolean,
  /** `workspaces.integrate` is running: the button says so and is not pressed again. */
  busy: Schema.Boolean,
  notice: Schema.String,
  error: Schema.String,
})

const Def = Html.component({ name: 'WorkspaceChip', model: Model, message: Message, events: IslandEvents })

/** The first line of a revision description: the confirmation lists what will land, not its body. */
const firstLine = (description: string) => description.split('\n')[0]?.trim() ?? ''

/**
 * What the Land confirmation says: the revisions about to move (up to five, then "and N more"), then the two facts a
 * person decides on — it is rebased onto the base, and nothing is pushed.
 */
const landBody = (where: Where): string => {
  const listed = where.revisions.slice(0, 5).map(revision => firstLine(revision.description) || '(no description)')
  const more = where.revisions.length - listed.length
  return [...listed, ...(more > 0 ? [`…and ${more} more`] : []), '', `Rebases onto ${where.base}, then moves it. Nothing is pushed.`].join('\n')
}

/** What one Land says when it is done: a conflict outranks the clean outcome, and names the next step. */
/** The Land question: the same for the button and the menu's row, so both ask in one voice. */
const askLand = (where: Where) =>
  AskConfirm.make({
    title: `Land ${where.ahead} revision${where.ahead === 1 ? '' : 's'} into ${where.base}?`,
    body: landBody(where),
    confirmLabel: 'Land',
  })

const landNotice = (landed: { readonly base: string; readonly revisions: ReadonlyArray<string>; readonly upToDate: boolean; readonly baseAdvanced: boolean }) =>
  landed.upToDate ? 'Nothing to land' : `Landed ${landed.revisions.length} revision${landed.revisions.length === 1 ? '' : 's'} into ${landed.base}`

const landError = (landed: { readonly base: string; readonly conflicts: ReadonlyArray<string> }) =>
  landed.conflicts.length === 0
    ? ''
    : `${landed.conflicts.length} conflicted revision${landed.conflicts.length === 1 ? '' : 's'} against ${landed.base}: resolve them, then Land again.`

export const WorkspaceChipNoDeps = Def.make({
  init: $ => $.set({ thread: '', where: null, loaded: false, open: false, pending: false, busy: false, notice: '', error: '' }).run(Load.make()),
  // Lead decision (2026-12-03): re-read when an answer lands in the thread (a turn wrote it), never on a timer.
  subscriptions: ({ model }) => [
    model.thread === ''
      ? false
      : Subscription.make('answers', model.thread, (threadId: string) =>
          Stream.unwrap(KernelClient.use(client => Effect.succeed(client.stream(messagesWatch, { thread: threadId, tail: 1 })))).pipe(
            Stream.filter(event => event._tag === 'Delta' && event.message.author.kind !== 'human'),
            Stream.map(() => Message.Refreshed()),
            Stream.catchCause(() => Stream.empty),
          ),
        ),
  ],
  update: {
    Refreshed: $ => $.run(Load.make()),
    Loaded: ($, { thread, where }) => $.evolve({ thread, where, loaded: true }),
    Toggled: ($, { open }) => $.evolve({ open }),
    ClickedLand: $ => {
      const where = $.model.where
      if (where === null || where.ahead === 0) return $.evolve({})
      return $.evolve({ open: false, pending: true, notice: '', error: '' }).run(askLand(where))
    },
    Picked: ($, { value }) => {
      if (value === 'land') {
        const where = $.model.where
        if (where === null || where.ahead === 0) return $.evolve({ open: false })
        return $.evolve({ open: false, pending: true, notice: '', error: '' }).run(askLand(where))
      }
      // The Version control panel on this thread's workspace: the shell opens it, beside the thread.
      return $.evolve({ open: false }).emit(IslandEvents.OpenPanel({ kind: 'vcs-history', params: { threadId: $.model.thread } }))
    },
    Cancelled: $ => $.evolve({ pending: false }),
    Confirmed: $ => ($.model.pending ? $.evolve({ pending: false, busy: true, error: '' }).run(Land.make({ thread: $.model.thread })) : $.evolve({})),
    Landed: ($, landed) => $.evolve({ busy: false, error: landError(landed), notice: landNotice(landed) }).run(Load.make()),
    Failed: ($, { message }) => $.evolve({ pending: false, busy: false, error: message }),
  },
  view: (h, model) => {
    const where = model.where
    if (where === null) return h.span.attr('data-workspace-chip', model.loaded ? 'none' : 'loading')
    const distance = where.ahead === 0 ? `on ${where.base}` : `${where.ahead} ahead of ${where.base}`
    const items = [
      { value: 'history', label: 'Open VCS graph' },
      // The menu reaches Land for a keyboard-only reader and a folded bar, where the sibling button may be hidden.
      ...(where.ahead === 0 ? [] : [{ value: 'land', label: `Land into ${where.base}…` }]),
    ]
    return h.span.class(styles.group).children(
      Menu(h, {
        key: 'workspace-menu',
        props: { open: model.open, id: 'workspace-menu', items, side: 'bottom', align: 'end' },
        onEmit: {
          Picked: ({ value }) => Message.Picked({ value }),
          Highlighted: () => undefined,
          RequestedQuery: () => undefined,
          Settled: () => undefined,
          RequestedOpen: () => Message.Toggled({ open: true }),
          RequestedClose: () => Message.Toggled({ open: false }),
        },
        view: menu =>
          h.span.children(
            menu
              .trigger({ element: h.button })
              .attr('type', 'button')
              .attr('id', 'workspace-chip')
              .attr('data-workspace-chip', where.name)
              .attr('aria-label', `Own workspace ${where.name}, ${distance}`)
              .attr('data-tip', `${where.name} · ${distance}`)
              .attr('data-tip-side', 'bottom')
              .class(headerChip.outlined)
              .children(
                h.span.class(headerChip.icon, workspaceIcon).attr('aria-hidden', 'true'),
                h.span.class(headerChip.strong).children('Own workspace'),
                h.span.class(headerChip.chevron).attr('aria-hidden', 'true'),
              ),
            menu
              .positioner(h.div.class(headerChip.positioner))
              .children(
                menu
                  .popup(h.div.class(headerChip.popup))
                  .children(
                    h.div
                      .class(headerChip.head)
                      .children(h.span.class(headerChip.title).children(where.name), h.span.class(headerChip.muted).children(`${where.vcs} · ${distance}`)),
                    h.div.class(headerChip.separator),
                    menu.item({ element: h.div, value: 'history' }).class(headerChip.entry).attr('data-workspace-action', 'history').children('Open VCS graph'),
                    where.ahead === 0
                      ? []
                      : menu
                          .item({ element: h.div, value: 'land' })
                          .class(headerChip.entry)
                          .attr('data-workspace-action', 'land')
                          .children(`Land into ${where.base}…`),
                  ),
              ),
          ),
      }),
      // The Land button: what landing would bring, and the one verb that does it, behind its confirmation. Hidden at 0.
      where.ahead === 0
        ? []
        : h.button
            .attr('type', 'button')
            .attr('data-land', String(where.ahead))
            .attr('aria-label', `Land ${where.ahead} revision${where.ahead === 1 ? '' : 's'} into ${where.base}`)
            .attr('aria-busy', String(model.busy))
            .attr('disabled', model.busy ? '' : undefined)
            .attr('data-tip', model.notice === '' ? `Land the ${where.ahead} revision${where.ahead === 1 ? '' : 's'} above ${where.base}` : model.notice)
            .attr('data-tip-side', 'bottom')
            .class(headerChip.outlined)
            .on('click', Message.ClickedLand())
            .children(h.span.class(headerChip.icon, landIcon).attr('aria-hidden', 'true'), h.span.class(headerChip.strong).children(`${where.ahead} to land`)),
      model.error === '' ? [] : h.span.attr('data-land-error', '').attr('role', 'alert').attr('hidden', '').children(model.error),
    )
  },
})

/** The chip and its Land button on Effect UI: their reads take this instance's thread (`local`), never a sibling island's. */
export const WorkspaceChip = WorkspaceChipNoDeps.pipe(
  Component.provide([Load.layer, AskConfirm.layer.pipe(Layer.provide(PageDialog.layer)), Land.layer], { local: true }),
)

export default { component: WorkspaceChip, events: IslandEvents } satisfies IslandModule
