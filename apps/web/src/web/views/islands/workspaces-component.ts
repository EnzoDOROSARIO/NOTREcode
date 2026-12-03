import { Command, Component, UiSchema } from '@effect/ui'
import { Html, HtmlCommand } from '@effect/ui/html'
import { Button } from '@effect/ui-kit'
import { Revision, Workspace, workspacesDiff, workspacesIntegrate, workspacesList, workspacesRemove, workspacesStatus } from '@maocode/workspace-jj/contracts'
import { Effect, Layer, Schema } from 'effect'
import { askPerson } from '@maocode/web-plugin/ask-person'
import { PageDialog } from '@maocode/web-plugin/dialog'
import { panelClasses, panelIcons, PanelParts } from '@maocode/web-plugin/panel'
import { settingsNote } from '../../design/common.ts'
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
 *
 * A row is one calm line of work (W15): its workspace's name, the base it moves and how many revisions sit above it;
 * the directory and the raw state are one fold away, and the one named verb — Integrate — is filled only when the row
 * holds a revision above its base. Diff is quiet, and Remove, the destructive one, lives last under the row's `⋯`.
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
  /** The row's `⋯`: the one overflow, where Remove lives last. */
  ToggledMenu: { thread: Schema.String },
  ClosedMenu: {},
  /** The row's Details: the directory and the raw state, folded away until asked for. */
  ToggledDetails: { thread: Schema.String },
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
/** Integrate and Remove ask first: a person answers it in the page dialog, and their answer is `Confirmed` or `Cancelled`. */
export class AskConfirm extends Command.Service<AskConfirm>()('workspaces-island/AskConfirm', {
  args: { title: Schema.String, body: Schema.String, confirmLabel: Schema.String, danger: Schema.Boolean },
  success: WorkspacesMessage,
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const dialogs = yield* PageDialog
      return ({
        title,
        body,
        confirmLabel,
        danger,
      }: {
        readonly title: string
        readonly body: string
        readonly confirmLabel: string
        readonly danger: boolean
      }) =>
        askPerson<typeof WorkspacesMessage.Type>(dialogs, {
          plugin: 'workspaces',
          title,
          body,
          confirmLabel,
          tone: danger ? 'danger' : 'primary',
          yes: WorkspacesMessage.Confirmed(),
          no: WorkspacesMessage.Cancelled(),
          busy: message => WorkspacesMessage.Failed({ message }),
        })
    }),
  )
}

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
  row: css.class({
    display: 'flex',
    flexDirection: 'column',
    gap: 1,
    paddingBlock: 1.5,
    paddingInline: 2,
    minWidth: 0,
    '& + &': { borderTopWidth: '1px', borderTopStyle: 'solid', borderTopColor: 'border' },
  }),
  head: css.class({ display: 'flex', alignItems: 'baseline', justifyContent: 'space-between', gap: 1.5, flexWrap: 'wrap', minWidth: 0 }),
  title: css.class({ fontWeight: 'medium', fontSize: 'md', overflowWrap: 'anywhere' }),
  /** The base and the revision count: what the row's one verb would move. */
  meta: css.class({ color: 'fg-muted', fontSize: 'sm', minWidth: 0, overflowWrap: 'anywhere' }),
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
  actions: css.class({ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 1, minWidth: 0 }),
  /** The fold: the row's directory and raw state, hidden until the user asks for them. */
  details: css.class({ display: 'flex', flexDirection: 'column', gap: 1, minWidth: 0 }),
  menu: css.class({
    display: 'flex',
    flexDirection: 'column',
    margin: 0,
    padding: 0.5,
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: 'border',
    borderRadius: 'md',
    backgroundColor: 'bg-raised',
    boxShadow: 'control',
  }),
  menuItem: css.class({
    display: 'flex',
    alignItems: 'center',
    minHeight: '28px',
    paddingInline: 1,
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: 'transparent',
    borderRadius: 'sm',
    backgroundColor: 'transparent',
    color: 'danger-ink',
    fontFamily: 'sans',
    fontSize: 'sm',
    textAlign: 'left',
    cursor: 'pointer',
    phone: { minHeight: '44px' },
    _hover: { backgroundColor: 'danger-subtle' },
  }),
  diff: css.class({ display: 'flex', flexDirection: 'column', gap: 1, minWidth: 0 }),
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
}

const WorkspacesModel = Schema.Struct({
  rows: Schema.Array(Row),
  diffOf: Schema.String,
  patch: Schema.String,
  truncated: Schema.Boolean,
  pending: Schema.NullOr(PendingWrite),
  /** The row whose `⋯` menu is open, `''` for none: one menu at a time. */
  menu: Schema.String,
  /** The row whose Details are unfolded, `''` for none: one fold at a time. */
  details: Schema.String,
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

const confirmBody = (action: PendingWriteValue['action']): string =>
  action === 'integrate'
    ? 'Its revisions are rebased, then the base advances; conflicts are reported, never forced.'
    : 'Its directory is deleted; a workspace that still holds unintegrated changes refuses to go.'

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

/**
 * The revisions a row holds above its base. An empty revision is the fresh working copy (or a description-only edit)
 * every clean workspace carries: a placeholder, not work to integrate, so it never draws the filled verb.
 */
const knownWork = (row: WorkspaceRow): ReadonlyArray<Revision> => row.revisions.filter(revision => !revision.empty)

/** The row's name: the workspace's own, or its directory when the record has no name. */
const displayName = (workspace: Workspace): string => {
  if (workspace.name.trim() !== '') return workspace.name
  const parts = workspace.path.split('/').filter(part => part !== '')
  return parts.at(-1) ?? workspace.path
}

/** The base as one line names it: a `refs/…` path keeps its last part, a full commit hash its short form. */
const shortBase = (base: string): string => {
  const named = base.startsWith('refs/') ? (base.split('/').at(-1) ?? base) : base
  return /^[0-9a-f]{12,}$/.test(named) ? named.slice(0, 8) : named
}

/** How much work sits above the base, in the row's own words: `nothing above base` reads as an answer, not a count. */
const revisionSummary = (row: WorkspaceRow): string => {
  const count = knownWork(row).length
  return count === 0 ? 'nothing above base' : `${count} revision${count === 1 ? '' : 's'} above`
}

/** The row's `⋯` control, so closing the menu by Escape puts the caret back on it. */
const menuRef = (thread: string) => Html.ref(`workspace-row-menu-${thread}`, 'button')

const returnFocus = (thread: string) => HtmlCommand.Focus.make({ ref: menuRef(thread) }).pipe(Command.asNoop)

/** The row's fold: the directory it lives in and the state it is in, both whole, both wrapped rather than clipped. */
const detailsView = WorkspacesDef.fragment((h, model: WorkspacesModel, row: WorkspaceRow) => {
  const open = model.details === row.workspace.thread
  return h.div
    .attr('id', `workspace-details-${row.workspace.thread}`)
    .attr('data-details', open ? 'true' : 'false')
    .attr('hidden', open ? undefined : '')
    .class(styles.details)
    .children(
      h.p.attr('data-details-path', '').class(styles.path).children(row.workspace.path),
      row.status.trim() === '' ? h.p.class(settingsNote).children('A clean working copy.') : h.pre.class(styles.status).children(row.status.trim()),
    )
})

/**
 * The row's one overflow: a real `menu`, its items buttons, Escape closing it from whichever control holds the caret.
 * Remove is the destructive one and sits last, so the row's own line keeps one named verb.
 */
const rowMenu = WorkspacesDef.fragment((h, row: WorkspaceRow) =>
  h.div
    .attr('data-menu-items', '')
    .attr('role', 'menu')
    .attr('aria-label', `Actions for ${displayName(row.workspace)}`)
    .class(styles.menu)
    .children(
      Button(h, {
        props: { type: 'button' },
        onPress: WorkspacesMessage.ClickedRemove({ thread: row.workspace.thread, path: row.workspace.path }),
      })
        .attr('role', 'menuitem')
        .attr('data-action', 'remove')
        .class(styles.menuItem)
        .on(
          'keydown',
          ({ key }) =>
            key === 'Escape'
              ? WorkspacesMessage.ClosedMenu()
              : key === 'Enter' || key === ' '
                ? WorkspacesMessage.ClickedRemove({ thread: row.workspace.thread, path: row.workspace.path })
                : undefined,
          { preventDefault: true },
        )
        .children('Remove'),
    ),
)

/**
 * No row to draw: the first read still running says so, a failed read leaves the alert above to say why (no empty state
 * claims there is none), and only an answered read with no workspace is the empty state.
 */
const emptyView = WorkspacesDef.fragment((h, model: WorkspacesModel) => {
  if (model.busy) return h.p.attr('id', 'workspaces-reading').class(panelClasses.note).children('Reading the workspaces…')
  if (model.error !== '') return []
  return h.div.attr('id', 'workspaces-empty').children(
    PanelParts.empty(h, {
      icon: panelIcons.branch,
      title: 'No thread workspace yet',
      text: 'The command palette’s “Workspaces: Create” makes one for a thread; from the CLI, `mao workspaces create <thread>`.',
    }),
  )
})

/**
 * One workspace: its name, the base and the count above it, then the one named verb — filled only when the row holds
 * work — the quiet Diff, the Details fold and the `⋯` whose last item is Remove.
 */
const rowView = WorkspacesDef.fragment((h, model: WorkspacesModel, row: WorkspaceRow) => {
  const thread = row.workspace.thread
  const base = row.workspace.base
  const menuOpen = model.menu === thread
  const detailsOpen = model.details === thread
  const work = knownWork(row).length
  const closesOnEscape = (key: string) => (key === 'Escape' && menuOpen ? WorkspacesMessage.ClosedMenu() : undefined)
  return h.li
    .key(thread)
    .class(styles.row)
    .attr('data-workspace', thread)
    .attr('data-menu', menuOpen ? 'true' : 'false')
    .on('keydown', ({ key }) => closesOnEscape(key), { preventDefault: true })
    .children(
      h.div
        .class(styles.head)
        .children(
          h.span.class(styles.title).children(displayName(row.workspace)),
          h.span.class(styles.meta).children(`${row.workspace.vcs} · base ${shortBase(base)} · ${revisionSummary(row)}`),
        ),
      h.div.class(styles.actions).children(
        Button(h, { props: { type: 'button', disabled: model.busy }, onPress: WorkspacesMessage.ClickedIntegrate({ thread, base }) })
          .attr('data-action', 'integrate')
          // One filled verb, and only for a row that holds a revision above its base: a clean workspace keeps the
          // control (the operation's own answer is still worth reaching) in the quiet treatment.
          .attr('data-primary', work === 0 ? undefined : 'true')
          .class(work === 0 ? buttonClasses.ghostSm : buttonClasses.primarySm)
          .children('Integrate'),
        Button(h, { props: { type: 'button' }, onPress: WorkspacesMessage.ClickedDiff({ thread }) })
          .attr('data-action', 'diff')
          .class(buttonClasses.ghostSm)
          .children('Diff'),
        Button(h, { props: { type: 'button' }, onPress: WorkspacesMessage.ToggledDetails({ thread }) })
          .attr('data-action', 'details')
          .attr('aria-expanded', detailsOpen ? 'true' : 'false')
          .attr('aria-controls', `workspace-details-${thread}`)
          .class(buttonClasses.ghostSm)
          .children('Details'),
        Button(h, { props: { type: 'button' }, onPress: WorkspacesMessage.ToggledMenu({ thread }) })
          .attr('data-action', 'menu')
          .attr('aria-label', `Actions for ${displayName(row.workspace)}`)
          .attr('aria-haspopup', 'menu')
          .attr('aria-expanded', menuOpen ? 'true' : 'false')
          .class(buttonClasses.iconSm)
          .ref(menuRef(thread))
          .on('keydown', ({ key }) => closesOnEscape(key), { preventDefault: true })
          .children('⋯'),
      ),
      detailsView(h, model, row),
      model.diffOf === thread ? diffView(h, model) : [],
      menuOpen ? rowMenu(h, row) : [],
    )
})

export const WorkspacesNoDeps = WorkspacesDef.make({
  init: $ =>
    $.set({ rows: [], diffOf: '', patch: '', truncated: false, pending: null, menu: '', details: '', notice: '', error: '', busy: true }).run(
      LoadWorkspaces.make(),
    ),
  update: {
    Loaded: ($, { rows }) => $.evolve({ rows, busy: false, error: '' }),
    LoadedDiff: ($, { thread, patch, truncated }) => $.evolve({ diffOf: thread, patch, truncated }),
    ClickedDiff: ($, { thread }) => $.evolve({ diffOf: thread, patch: '', truncated: false }).run(LoadDiff.make({ thread })),
    ClickedIntegrate: ($, { thread, base }) =>
      $.evolve({ pending: { action: 'integrate', thread, what: base }, menu: '', notice: '' }).run(
        AskConfirm.make({ title: `Integrate this workspace into ${base}?`, body: confirmBody('integrate'), confirmLabel: 'Integrate', danger: false }),
      ),
    ClickedRemove: ($, { thread, path }) =>
      $.evolve({ pending: { action: 'remove', thread, what: path }, menu: '', notice: '' }).run(
        AskConfirm.make({ title: `Remove ${path}?`, body: confirmBody('remove'), confirmLabel: 'Remove', danger: true }),
      ),
    ToggledMenu: ($, { thread }) => $.evolve({ menu: $.model.menu === thread ? '' : thread }),
    ClosedMenu: $ => ($.model.menu === '' ? $.evolve({}) : $.evolve({ menu: '' }).run(returnFocus($.model.menu))),
    ToggledDetails: ($, { thread }) => $.evolve({ details: $.model.details === thread ? '' : thread }),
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
      .attr('data-panel-page', '')
      .attr('aria-busy', String(model.busy))
      .class(panelClasses.page)
      .children(
        PanelParts.header(h, {
          title: 'Workspaces',
          count: model.error === '' ? model.rows.length : undefined,
          subtitle: 'Every thread workspace, its revision and what it changed against the base.',
        }),
        model.error === '' ? h.p.attr('id', 'workspaces-error') : PanelParts.error(h, { message: model.error, id: 'workspaces-error' }),
        model.notice === '' ? [] : h.p.attr('id', 'workspaces-notice').attr('role', 'status').class(panelClasses.notice).children(model.notice),
        model.rows.length === 0
          ? emptyView(h, model)
          : h.ul
              .attr('id', 'workspaces-list')
              .class(panelClasses.list)
              .children(...model.rows.map(row => rowView(h, model, row))),
      ),
})

/** What the panel tells the shell: the one upward event an island has (`effect-ui/island.ts`). */
/** What the section tells the shell: the one upward event an island has (`effect-ui/island.ts`). */
export const events = IslandEvents

/** Workspaces on Effect UI: its Commands read and write through the page's connection, provided by the island. */
/** The workspace list on Effect UI: its Commands read, integrate and remove through the page's connection. */
export const component = WorkspacesNoDeps.pipe(
  Component.provide([LoadWorkspaces.layer, LoadDiff.layer, Integrate.layer, Remove.layer, AskConfirm.layer.pipe(Layer.provide(PageDialog.layer))]),
)
