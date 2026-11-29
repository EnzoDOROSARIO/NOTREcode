import { Command, Component, UiSchema } from '@effect/ui'
import { Html } from '@effect/ui/html'
import { Button } from '@effect/ui-kit'
import { Revision, Workspace, workspacesDiff, workspacesIntegrate, workspacesList, workspacesRemove, workspacesStatus } from '@maocode/workspace-jj/contracts'
import { Effect, Schema } from 'effect'
import { inlineError, settingsNote, settingsPanel } from '../../design/common.ts'
import { css } from '../../design/css.ts'
import { IslandEvents } from '../../effect-ui/island.ts'
import { describeError } from '../../errors.ts'
import { KernelClient } from '../../kernel-client.ts'
import { buttonClasses } from '../../ui/button-classes.ts'

/**
 * The Workspaces panel (`plans/ui-parity.md` §4.1): every thread workspace `workspaces.list` records, with the state
 * `workspaces.status` reports, the patch `workspaces.diff` shows, and the two writes — integrate and remove — each
 * behind its own confirmation. An Effect UI island (`effect-ui/island.ts`): it reads through the page's connection and
 * the shell gives it a palette row and a panel kind (`effect-ui/islands.ts`).
 */

const Row = Schema.Struct({
  workspace: Workspace,
  /** `jj status` (or `git status`) in the workspace, as the operation returned it. */
  status: Schema.String,
  revisions: Schema.Array(Revision),
})

/** The write waiting for its confirmation: nothing is integrated or removed until the user answers. */
const PendingWrite = Schema.Struct({
  action: Schema.Literals(['integrate', 'remove']),
  thread: Schema.String,
  /** What the confirm names: the base Integrate moves, or the path Remove deletes. */
  what: Schema.String,
})

export const WorkspacesMessage = UiSchema.TaggedEnum({
  Loaded: { rows: Schema.Array(Row) },
  LoadedDiff: { thread: Schema.String, patch: Schema.String, truncated: Schema.Boolean },
  ClickedDiff: { thread: Schema.String },
  ClickedIntegrate: { thread: Schema.String, base: Schema.String },
  ClickedRemove: { thread: Schema.String, path: Schema.String },
  Cancelled: {},
  Confirmed: {},
  Integrated: {
    thread: Schema.String,
    base: Schema.String,
    revisions: Schema.Array(Revision),
    conflicts: Schema.Array(Revision),
    baseAdvanced: Schema.Boolean,
    upToDate: Schema.Boolean,
    note: Schema.NullOr(Schema.String),
  },
  Removed: { thread: Schema.String, name: Schema.String, path: Schema.String },
  Failed: { message: Schema.String },
})

/** The panel's data: `workspaces.list` and one `workspaces.status` per row, then the one diff it shows. */
export class LoadWorkspaces extends Command.Service<LoadWorkspaces>()('workspaces-island/LoadWorkspaces', {
  args: {},
  success: WorkspacesMessage,
  mode: 'switch',
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* KernelClient
      return () =>
        Effect.gen(function* () {
          const workspaces = yield* client.invoke(workspacesList, {})
          const rows = yield* Effect.forEach(
            workspaces,
            workspace =>
              client
                .invoke(workspacesStatus, { thread: workspace.thread })
                .pipe(Effect.map(status => ({ workspace, status: status.status, revisions: status.revisions }))),
            // One call per workspace, bounded by what the installation records: the panel waits for all of them once.
            { concurrency: 'unbounded' },
          )
          return WorkspacesMessage.Loaded({ rows })
        }).pipe(Effect.match({ onSuccess: loaded => loaded, onFailure: error => WorkspacesMessage.Failed({ message: describeError(error) }) }))
    }),
  )
}

/** `workspaces.diff` for one workspace: the patch it shows, or why it could not read it. */
export class LoadDiff extends Command.Service<LoadDiff>()('workspaces-island/LoadDiff', {
  args: { thread: Schema.String },
  success: WorkspacesMessage,
  mode: 'switch',
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* KernelClient
      return ({ thread }: { readonly thread: string }) =>
        client.invoke(workspacesDiff, { thread }).pipe(
          Effect.match({
            onSuccess: diff => WorkspacesMessage.LoadedDiff({ thread, patch: diff.patch, truncated: diff.truncated }),
            onFailure: error => WorkspacesMessage.Failed({ message: describeError(error) }),
          }),
        )
    }),
  )
}

/** `workspaces.integrate`: rebases the workspace's revisions onto its base, then the list is read again. */
export class Integrate extends Command.Service<Integrate>()('workspaces-island/Integrate', {
  args: { thread: Schema.String },
  success: WorkspacesMessage,
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* KernelClient
      return ({ thread }: { readonly thread: string }) =>
        client.invoke(workspacesIntegrate, { thread }).pipe(
          Effect.match({
            onSuccess: integrated =>
              WorkspacesMessage.Integrated({
                thread,
                base: integrated.base,
                revisions: integrated.revisions,
                conflicts: integrated.conflicts,
                baseAdvanced: integrated.baseAdvanced,
                upToDate: integrated.upToDate,
                note: integrated.note,
              }),
            onFailure: error => WorkspacesMessage.Failed({ message: describeError(error) }),
          }),
        )
    }),
  )
}

/** `workspaces.remove`: deletes the workspace directory and its record; the user confirmed first. */
export class Remove extends Command.Service<Remove>()('workspaces-island/Remove', {
  args: { thread: Schema.String },
  success: WorkspacesMessage,
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* KernelClient
      return ({ thread }: { readonly thread: string }) =>
        client.invoke(workspacesRemove, { thread, confirm: true }).pipe(
          Effect.match({
            onSuccess: removed => WorkspacesMessage.Removed({ thread: removed.thread, name: removed.name, path: removed.path }),
            onFailure: error => WorkspacesMessage.Failed({ message: describeError(error) }),
          }),
        )
    }),
  )
}

const styles = {
  list: css.class({ margin: 0, padding: 0, borderWidth: '1px', borderStyle: 'solid', borderColor: 'border', borderRadius: 'lg', listStyle: 'none' }),
  row: css.class({
    display: 'flex',
    flexDirection: 'column',
    gap: 1,
    paddingBlock: 1.25,
    paddingInline: 1.75,
    '& + &': { borderTopWidth: '1px', borderTopStyle: 'solid', borderTopColor: 'border' },
  }),
  head: css.class({ display: 'flex', alignItems: 'baseline', justifyContent: 'space-between', gap: 1.5, flexWrap: 'wrap' }),
  title: css.class({ fontWeight: 'medium', fontSize: 'md', overflowWrap: 'anywhere' }),
  facts: css.class({ color: 'fg-muted', fontSize: 'sm' }),
  path: css.class({ margin: 0, color: 'fg-muted', fontSize: 'sm', overflowWrap: 'anywhere' }),
  status: css.class({
    margin: 0,
    padding: 1,
    backgroundColor: 'bg-muted',
    borderRadius: 'md',
    color: 'fg-muted',
    fontFamily: 'mono',
    fontSize: 'xs',
    whiteSpace: 'pre-wrap',
    overflowWrap: 'anywhere',
  }),
  actions: css.class({ display: 'flex', flexWrap: 'wrap', gap: 1 }),
  diff: css.class({ display: 'flex', flexDirection: 'column', gap: 1 }),
  patch: css.class({
    margin: 0,
    padding: 1.5,
    backgroundColor: 'bg-code',
    borderRadius: 'md',
    fontFamily: 'mono',
    fontSize: 'xs',
    lineHeight: 'code',
    maxHeight: '320px',
    overflow: 'auto',
    whiteSpace: 'pre',
  }),
  confirm: css.class({
    display: 'flex',
    flexWrap: 'wrap',
    alignItems: 'center',
    gap: 1.5,
    paddingBlock: 1.25,
    paddingInline: 1.5,
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: 'danger',
    borderRadius: 'md',
  }),
}

const WorkspacesModel = Schema.Struct({
  rows: Schema.Array(Row),
  diffOf: Schema.String,
  patch: Schema.String,
  truncated: Schema.Boolean,
  pending: Schema.NullOr(PendingWrite),
  notice: Schema.String,
  error: Schema.String,
  busy: Schema.Boolean,
})

type WorkspacesModel = typeof WorkspacesModel.Type
type WorkspaceRow = typeof Row.Type
/** The confirmed write's payload, as the model holds it. */
type PendingWriteValue = typeof PendingWrite.Type

const WorkspacesDef = Html.component({ name: 'Workspaces', model: WorkspacesModel, message: WorkspacesMessage, events: IslandEvents })

/** What one write says when it is done: a conflict outranks the clean outcome, and needs the user's next step. */
const integratedError = (out: { readonly base: string; readonly conflicts: ReadonlyArray<Revision> }): string =>
  out.conflicts.length === 0 ? '' : `${out.conflicts.length} conflicted revision(s) against ${out.base}: resolve them in the workspace, then Integrate again.`

const integratedNotice = (out: {
  readonly base: string
  readonly revisions: ReadonlyArray<Revision>
  readonly conflicts: ReadonlyArray<Revision>
  readonly baseAdvanced: boolean
  readonly upToDate: boolean
  readonly note: string | null
}): string => {
  if (out.conflicts.length > 0) return ''
  if (out.upToDate) return `Nothing to integrate into ${out.base}.`
  if (out.baseAdvanced) return `Integrated ${out.revisions.length} revision(s) into ${out.base}.`
  return `Rebased ${out.revisions.length} revision(s) onto ${out.base}; the base was not moved${out.note === null ? '.' : `: ${out.note}`}`
}

const confirmText = (pending: PendingWriteValue): string =>
  pending.action === 'integrate'
    ? `Integrate this workspace into ${pending.what}? Its revisions are rebased, then the base advances; conflicts are reported, never forced.`
    : `Remove ${pending.what}? Its directory is deleted and a workspace that still holds unintegrated changes refuses to go.`

/** `workspaces.diff`'s patch in a `<pre>`; nothing changed is said, not shown as an empty block. */
const diffView = WorkspacesDef.fragment((h, model: WorkspacesModel) =>
  h.div
    .class(styles.diff)
    .children(
      model.patch.trim() === ''
        ? h.p.class(settingsNote).children('No change against the base.')
        : h.pre.attr('data-diff', '').class(styles.patch).children(model.patch),
      model.truncated ? h.p.class(settingsNote).children('The patch was cut at a file boundary: narrow the workspace to see the rest.') : [],
    ),
)

/** The confirmation of one write: nothing is integrated or removed until the user answers it. */
const confirmView = WorkspacesDef.fragment((h, pending: PendingWriteValue) =>
  h.div
    .attr('data-confirm', pending.action)
    .attr('role', 'alertdialog')
    .attr('aria-label', pending.action === 'integrate' ? 'Integrate the workspace' : 'Remove the workspace')
    .class(styles.confirm)
    .children(
      h.p.class(settingsNote).children(confirmText(pending)),
      h.div.class(styles.actions).children(
        Button(h, { props: { type: 'button' }, onPress: WorkspacesMessage.Confirmed() })
          .attr('data-action', 'confirm')
          .class(pending.action === 'integrate' ? buttonClasses.primarySm : buttonClasses.danger)
          .children(pending.action === 'integrate' ? 'Integrate' : 'Remove'),
        Button(h, { props: { type: 'button' }, onPress: WorkspacesMessage.Cancelled() })
          .attr('data-action', 'cancel')
          .class(buttonClasses.secondarySm)
          .children('Cancel'),
      ),
    ),
)

/** One workspace: its revision control and base, its directory, the state it is in, and the three actions. */
const rowView = WorkspacesDef.fragment((h, model: WorkspacesModel, row: WorkspaceRow) => {
  const thread = row.workspace.thread
  const base = row.workspace.base
  const pending = model.pending !== null && model.pending.thread === thread ? model.pending : null
  return h.li
    .key(thread)
    .class(styles.row)
    .attr('data-workspace', thread)
    .children(
      h.div
        .class(styles.head)
        .children(h.span.class(styles.title).children(thread), h.span.class(styles.facts).children(`${row.workspace.vcs} · base ${base}`)),
      h.p.class(styles.path).children(row.workspace.path),
      row.status.trim() === '' ? [] : h.pre.class(styles.status).children(row.status.trim()),
      h.p.class(settingsNote).children(row.revisions.length === 0 ? `No revision above ${base}.` : `${row.revisions.length} revision(s) above ${base}.`),
      h.div.class(styles.actions).children(
        Button(h, { props: { type: 'button' }, onPress: WorkspacesMessage.ClickedDiff({ thread }) })
          .attr('data-action', 'diff')
          .class(buttonClasses.secondarySm)
          .children('Diff'),
        Button(h, { props: { type: 'button', disabled: model.busy }, onPress: WorkspacesMessage.ClickedIntegrate({ thread, base }) })
          .attr('data-action', 'integrate')
          .class(buttonClasses.primarySm)
          .children('Integrate'),
        Button(h, { props: { type: 'button', disabled: model.busy }, onPress: WorkspacesMessage.ClickedRemove({ thread, path: row.workspace.path }) })
          .attr('data-action', 'remove')
          .class(buttonClasses.danger)
          .children('Remove'),
      ),
      model.diffOf === thread ? diffView(h, model) : [],
      pending === null ? [] : confirmView(h, pending),
    )
})

export const WorkspacesNoDeps = WorkspacesDef.make({
  init: $ => $.set({ rows: [], diffOf: '', patch: '', truncated: false, pending: null, notice: '', error: '', busy: false }).run(LoadWorkspaces.make()),
  update: {
    Loaded: ($, { rows }) => $.evolve({ rows, busy: false, error: '' }),
    LoadedDiff: ($, { thread, patch, truncated }) => $.evolve({ diffOf: thread, patch, truncated }),
    ClickedDiff: ($, { thread }) => $.evolve({ diffOf: thread, patch: '', truncated: false }).run(LoadDiff.make({ thread })),
    ClickedIntegrate: ($, { thread, base }) => $.evolve({ pending: { action: 'integrate', thread, what: base }, notice: '' }),
    ClickedRemove: ($, { thread, path }) => $.evolve({ pending: { action: 'remove', thread, what: path }, notice: '' }),
    Cancelled: $ => $.evolve({ pending: null }),
    Confirmed: $ => {
      const pending = $.model.pending
      if (pending === null) return $.evolve({})
      const write = pending.action === 'integrate' ? Integrate.make({ thread: pending.thread }) : Remove.make({ thread: pending.thread })
      return $.evolve({ pending: null, busy: true, error: '' }).run(write)
    },
    Integrated: ($, integrated) =>
      $.evolve({ busy: false, error: integratedError(integrated), notice: integratedNotice(integrated) }).run(LoadWorkspaces.make()),
    Removed: ($, { name, path }) => $.evolve({ busy: false, notice: `Removed ${name} (${path}).` }).run(LoadWorkspaces.make()),
    Failed: ($, { message }) => $.evolve({ busy: false, error: message }),
  },
  view: (h, model) =>
    h.section
      .attr('id', 'workspaces-panel')
      .attr('aria-busy', String(model.busy))
      .class(settingsPanel)
      .children(
        model.error === ''
          ? h.p.attr('id', 'workspaces-error')
          : h.p.attr('id', 'workspaces-error').attr('role', 'alert').class(inlineError).children(model.error),
        model.notice === '' ? [] : h.p.attr('id', 'workspaces-notice').attr('role', 'status').class(settingsNote).children(model.notice),
        model.rows.length === 0
          ? // A failed read knows nothing about the list: the alert says why, and no empty state claims there is none.
            model.error === ''
            ? h.p
                .attr('id', 'workspaces-empty')
                .class(settingsNote)
                .children('No thread workspace yet. `mao workspaces create <thread>` makes one for a thread, branched from the configured base.')
            : []
          : h.ul
              .attr('id', 'workspaces-list')
              .class(styles.list)
              .children(...model.rows.map(row => rowView(h, model, row))),
      ),
})

/** What the panel tells the shell: the one upward event an island has (`effect-ui/island.ts`). */
/** What the section tells the shell: the one upward event an island has (`effect-ui/island.ts`). */
export const events = IslandEvents

/** Workspaces on Effect UI: its Commands read and write through the page's connection, provided by the island. */
/** The workspace list on Effect UI: its Commands read, integrate and remove through the page's connection. */
export const component = WorkspacesNoDeps.pipe(Component.provide([LoadWorkspaces.layer, LoadDiff.layer, Integrate.layer, Remove.layer]))
