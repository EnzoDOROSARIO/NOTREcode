import { Command, Component, UiSchema } from '@effect/ui'
import { Html, HtmlCommand } from '@effect/ui/html'
import { Button } from '@effect/ui-kit'
import { Effect, Layer, Schema } from 'effect'
import { askPerson } from '@maocode/web-plugin/ask-person'
import { PageDialog } from '@maocode/web-plugin/dialog'
import { panelClasses, panelIcons, PanelParts } from '@maocode/web-plugin/panel'
import { css } from '@maocode/design/css'
import { IslandEvents, type IslandModule } from '@maocode/web-plugin'
import { buttonClasses } from '@maocode/web-plugin/button-classes'
import { KernelClient } from '@maocode/web-plugin/client'
import { classes, phoneTargets, settingsNote } from '@maocode/web-plugin/design'
import { copyText } from '@maocode/web-plugin/clipboard'
import { iconMasks } from '@maocode/web-plugin/icons'
import { threadsGet } from '@maocode/threads/contracts'
import { describeError } from '@maocode/web-plugin/errors'
import { Revision, Workspace, workspacesDiff, workspacesIntegrate, workspacesList, workspacesRemove, workspacesStatus } from '../contracts.ts'
import { TextKit } from '@maocode/runtime-contracts/text'
import { VcsFileChange } from '../vcs-contracts.ts'

/**
 * The Workspaces panel (`plans/work/ui-parity.md` §4.1; rebuilt after `docs/research/policies-workspaces-2026-12-05.md`):
 * every thread workspace `workspaces.list` records, laid out as VS Code's Source Control lays out several repositories —
 * each one named by its thread's title, its base and how much sits above it, then its Changes (one line per file: the
 * status letter, the name, the folder muted) and, as lazyjj and Tower list them, the revisions above the base (short
 * change id, description). The patch `workspaces.diff` shows opens under the row, and the two writes — integrate and
 * remove — each wait for their own confirmation. No raw `jj status` and no absolute path in the row: the path is copied
 * from the row's `⋯`.
 *
 * An Effect UI island (`effect-ui/island.ts`): it reads through the page's connection and the shell gives it a palette
 * row and a panel kind (`effect-ui/islands.ts`). The one named verb — Integrate — is filled only when the row holds a
 * revision above its base; Remove, the destructive one, lives last under the row's `⋯`.
 */

const Row = Schema.Struct({
  workspace: Workspace,
  /** The thread's title (`threads.get`); `''` when the thread is gone, and the row falls back to the workspace's name. */
  title: Schema.String,
  revisions: Schema.Array(Revision),
  /** Every file the workspace changed against its base (`workspaces.status`). */
  files: Schema.Array(VcsFileChange),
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
  /** The row's `⋯` › Copy path: the workspace directory onto the clipboard. */
  ClickedCopyPath: { path: Schema.String },
  /** The row's "N more": the rest of its Changes. */
  ToggledFiles: { thread: Schema.String },
  Copied: { message: Schema.String },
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

/** The panel's data: `workspaces.list`, then per row `workspaces.status` and the thread's title, then the one diff it shows. */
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
              Effect.all({
                status: client.invoke(workspacesStatus, { thread: workspace.thread }),
                // A workspace whose thread is gone keeps its row: it is named by its directory instead.
                title: client.invoke(threadsGet, { thread: workspace.thread }).pipe(
                  Effect.map(thread => thread.title),
                  Effect.orElseSucceed(() => ''),
                ),
              }).pipe(Effect.map(({ status, title }) => ({ workspace, title, revisions: status.revisions, files: status.files }))),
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

/** The row's Copy path: the directory onto the clipboard, or the path to copy by hand when the browser refuses. */
export class CopyPath extends Command.Service<CopyPath>()('workspaces-island/CopyPath', {
  args: { path: Schema.String },
  success: WorkspacesMessage,
}) {
  static readonly layer = this.toLayer(
    Effect.succeed(({ path }: { readonly path: string }) =>
      Effect.map(copyText(path), done => WorkspacesMessage.Copied({ message: done ? `Copied ${path}` : `The browser refused the clipboard: ${path}` })),
    ),
  )
}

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
  row: css.class({
    display: 'flex',
    flexDirection: 'column',
    gap: 1,
    paddingBlock: 1.5,
    paddingInline: 2,
    minWidth: 0,
    '& + &': { borderTopWidth: '1px', borderTopStyle: 'solid', borderTopColor: 'border' },
    phone: { paddingInline: 1.5 },
  }),
  head: css.class({ display: 'flex', alignItems: 'flex-start', justifyContent: 'space-between', gap: 1.5, flexWrap: 'wrap', minWidth: 0 }),
  main: css.class({ display: 'flex', flexDirection: 'column', gap: 0.25, minWidth: 0, flex: '1 1 240px' }),
  title: css.class({ margin: 0, display: 'flex', alignItems: 'center', gap: 0.75, fontWeight: 'medium', fontSize: 'md', color: 'fg', minWidth: 0 }),
  titleText: css.class({ minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }),
  glyph: css.class({ color: 'fg-muted' }),
  /** The project, the VCS, the base and the revision count: what the row's one verb would move. */
  meta: css.class({ margin: 0, color: 'fg-muted', fontSize: 'sm', minWidth: 0, overflowWrap: 'anywhere' }),
  actions: css.class({ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 1, minWidth: 0 }),
  group: css.class({ display: 'flex', flexDirection: 'column', minWidth: 0, margin: 0, padding: 0, listStyle: 'none' }),
  groupTitle: css.class({ margin: 0, paddingBlock: 0.25, color: 'fg-subtle', fontSize: 'xs', fontWeight: 'medium' }),
  /** VS Code's Changes row: 22 px, the name, the folder muted, the status letter at the end in its colour. */
  file: css.class({
    display: 'flex',
    alignItems: 'center',
    gap: 1,
    minHeight: '24px',
    minWidth: 0,
    fontSize: 'sm',
    phone: { minHeight: '32px' },
  }),
  fileName: css.class({ flex: 'none', maxWidth: '60%', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', color: 'fg' }),
  fileDir: css.class({ flex: '1 1 0', minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', color: 'fg-subtle', fontSize: 'xs' }),
  letter: css.class({
    flex: 'none',
    width: '14px',
    textAlign: 'center',
    fontFamily: 'mono',
    fontSize: 'xs',
    fontWeight: 'semibold',
    color: 'warning-ink',
    '&[data-file-status="added"]': { color: 'success-ink' },
    '&[data-file-status="deleted"]': { color: 'danger-ink' },
    '&[data-file-status="renamed"], &[data-file-status="copied"]': { color: 'accent-ink' },
  }),
  more: css.class({
    alignSelf: 'flex-start',
    minHeight: '24px',
    padding: 0,
    border: 0,
    backgroundColor: 'transparent',
    color: 'fg-muted',
    font: 'inherit',
    fontSize: 'xs',
    cursor: 'pointer',
    _hover: { color: 'fg' },
    phone: { minHeight: '44px' },
  }),
  /** lazyjj's revision line: the short change id in mono, then the description. */
  revision: css.class({ display: 'flex', alignItems: 'baseline', gap: 1, minHeight: '24px', minWidth: 0, fontSize: 'sm' }),
  changeId: css.class({ flex: 'none', fontFamily: 'mono', fontSize: 'xs', color: 'accent-ink' }),
  description: css.class({ flex: '1 1 0', minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', color: 'fg' }),
  untitled: css.class({ color: 'fg-subtle', fontStyle: 'italic' }),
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
    color: 'fg',
    fontFamily: 'sans',
    fontSize: 'sm',
    textAlign: 'left',
    cursor: 'pointer',
    phone: { minHeight: '44px' },
    _hover: { backgroundColor: 'bg-hover' },
  }),
  menuDanger: css.class({ color: 'danger-ink', _hover: { backgroundColor: 'danger-subtle' } }),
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
  /** The rows whose whole Changes list is shown, past the first few files. */
  expanded: Schema.Array(Schema.String),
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
  return count === 0 ? 'nothing above base' : `${TextKit.plural({ count: count, one: 'revision' })} above`
}

/** The row's `⋯` control, so closing the menu by Escape puts the caret back on it. */
const menuRef = (thread: string) => Html.ref(`workspace-row-menu-${thread}`, 'button')

const returnFocus = (thread: string) => HtmlCommand.Focus.make({ ref: menuRef(thread) }).pipe(Command.asNoop)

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
      Button(h, { props: { type: 'button' }, onPress: WorkspacesMessage.ClickedCopyPath({ path: row.workspace.path }) })
        .attr('role', 'menuitem')
        .attr('data-action', 'copy-path')
        .attr('data-tip', row.workspace.path)
        .class(styles.menuItem)
        .on('keydown', ({ key }) => (key === 'Escape' ? WorkspacesMessage.ClosedMenu() : undefined), { preventDefault: true })
        .children('Copy path'),
      Button(h, {
        props: { type: 'button' },
        onPress: WorkspacesMessage.ClickedRemove({ thread: row.workspace.thread, path: row.workspace.path }),
      })
        .attr('role', 'menuitem')
        .attr('data-action', 'remove')
        .class(classes(styles.menuItem, styles.menuDanger))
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
      text: 'The command palette’s “Workspaces: Create” makes one for a thread; from a terminal, mao workspaces create does the same.',
    }),
  )
})

/** A Changes list shows this many files before its "more" line (VS Code's list scrolls; a row in a list of rows folds). */
const filesShown = 6

const statusLetter = { added: 'A', modified: 'M', deleted: 'D', renamed: 'R', copied: 'C' } satisfies Record<VcsFileChange['status'], string>

/** A file as VS Code's Changes list names it: the file name, then its folder muted (a rename by its new path). */
const splitPath = (path: string) => {
  const target = path.split(' => ').at(-1) ?? path
  const slash = target.lastIndexOf('/')
  return slash === -1 ? { name: target, folder: '' } : { name: target.slice(slash + 1), folder: target.slice(0, slash) }
}

const projectName = (project: string) =>
  project
    .split('/')
    .filter(part => part !== '')
    .at(-1) ?? project

/** The row's Changes: one line per file, the first few until the person asks for the rest. */
const filesView = WorkspacesDef.fragment((h, model: WorkspacesModel, row: WorkspaceRow) => {
  const thread = row.workspace.thread
  const all = model.expanded.includes(thread)
  const shown = all ? row.files : row.files.slice(0, filesShown)
  return h.div.class(styles.group).children(
    h.p.class(styles.groupTitle).children(`Changes · ${row.files.length}`),
    h.ul
      .attr('data-workspace-files', thread)
      .class(styles.group)
      .children(
        ...shown.map(file => {
          const named = splitPath(file.path)
          return h.li
            .key(file.path)
            .attr('data-file', file.path)
            .attr('data-tip', file.path)
            .class(styles.file)
            .children(
              h.span.class(styles.fileName).children(named.name),
              h.span.class(styles.fileDir).children(named.folder),
              h.span.attr('data-file-status', file.status).attr('aria-label', file.status).class(styles.letter).children(statusLetter[file.status]),
            )
        }),
      ),
    row.files.length > shown.length
      ? h.button
          .attr('type', 'button')
          .attr('data-action', 'more-files')
          .class(styles.more)
          .on('click', () => WorkspacesMessage.ToggledFiles({ thread }))
          .children(`${row.files.length - shown.length} more`)
      : [],
  )
})

/** lazyjj's and Tower's revision list: the work above the base, newest first, with its short change id. */
const revisionsView = WorkspacesDef.fragment((h, row: WorkspaceRow) => {
  const work = knownWork(row)
  return h.div.class(styles.group).children(
    h.p.class(styles.groupTitle).children(`Revisions · ${work.length}`),
    h.ul
      .attr('data-workspace-revisions', row.workspace.thread)
      .class(styles.group)
      .children(
        ...work.map(revision => {
          const line = revision.description.split('\n')[0]?.trim() ?? ''
          return h.li
            .key(revision.changeId)
            .attr('data-revision', revision.changeId)
            .class(styles.revision)
            .children(
              h.span.class(styles.changeId).children(revision.changeId.slice(0, 8)),
              line === ''
                ? h.span.class(classes(styles.description, styles.untitled)).children('no description')
                : h.span.class(styles.description).children(line),
              revision.conflicted ? h.span.attr('data-conflicted', '').class(panelClasses.chipDanger).children('conflict') : [],
            )
        }),
      ),
  )
})

/**
 * One workspace, as VS Code's Source Control draws one repository among several: its thread's title, the project, the
 * base and the count above it, the one named verb — filled only when the row holds work — the quiet Diff and the `⋯`;
 * then its Changes and its revisions.
 */
const rowView = WorkspacesDef.fragment((h, model: WorkspacesModel, row: WorkspaceRow) => {
  const thread = row.workspace.thread
  const base = row.workspace.base
  const menuOpen = model.menu === thread
  const work = knownWork(row).length
  const name = row.title.trim() === '' ? displayName(row.workspace) : row.title
  const closesOnEscape = (key: string) => (key === 'Escape' && menuOpen ? WorkspacesMessage.ClosedMenu() : undefined)
  return h.li
    .key(thread)
    .class(styles.row)
    .attr('data-workspace', thread)
    .attr('data-menu', menuOpen ? 'true' : 'false')
    .on('keydown', ({ key }) => closesOnEscape(key), { preventDefault: true })
    .children(
      h.div.class(styles.head).children(
        h.div.class(styles.main).children(
          h.p
            .attr('data-workspace-title', thread)
            .attr('data-tip', row.workspace.name)
            .class(styles.title)
            .children(h.span.class(classes(iconMasks.branch, styles.glyph)).attr('aria-hidden', 'true'), h.span.class(styles.titleText).children(name)),
          h.p
            .attr('data-workspace-meta', thread)
            .class(styles.meta)
            .children(`${projectName(row.workspace.project)} · ${row.workspace.vcs} · base ${shortBase(base)} · ${revisionSummary(row)}`),
        ),
        h.div.class(styles.actions).children(
          Button(h, { props: { type: 'button', disabled: model.busy }, onPress: WorkspacesMessage.ClickedIntegrate({ thread, base }) })
            .attr('data-action', 'integrate')
            // One filled verb, and only for a row that holds a revision above its base: a clean workspace keeps the
            // control (the operation's own answer is still worth reaching) in the quiet treatment.
            .attr('data-primary', work === 0 ? undefined : 'true')
            .class(classes(work === 0 ? buttonClasses.ghostSm : buttonClasses.primarySm, phoneTargets))
            .children('Integrate'),
          Button(h, { props: { type: 'button' }, onPress: WorkspacesMessage.ClickedDiff({ thread }) })
            .attr('data-action', 'diff')
            .class(classes(buttonClasses.ghostSm, phoneTargets))
            .children('Diff'),
          Button(h, { props: { type: 'button' }, onPress: WorkspacesMessage.ToggledMenu({ thread }) })
            .attr('data-action', 'menu')
            .attr('aria-label', `Actions for ${name}`)
            .attr('aria-haspopup', 'menu')
            .attr('aria-expanded', menuOpen ? 'true' : 'false')
            .class(classes(buttonClasses.iconSm, phoneTargets))
            .ref(menuRef(thread))
            .on('keydown', ({ key }) => closesOnEscape(key), { preventDefault: true })
            .children('⋯'),
        ),
      ),
      menuOpen ? rowMenu(h, row) : [],
      row.files.length === 0 ? [] : filesView(h, model, row),
      work === 0 ? [] : revisionsView(h, row),
      model.diffOf === thread ? diffView(h, model) : [],
    )
})

export const WorkspacesNoDeps = WorkspacesDef.make({
  init: $ =>
    $.set({ rows: [], diffOf: '', patch: '', truncated: false, pending: null, menu: '', expanded: [], notice: '', error: '', busy: true }).run(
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
    ToggledFiles: ($, { thread }) =>
      $.evolve({ expanded: $.model.expanded.includes(thread) ? $.model.expanded.filter(each => each !== thread) : [...$.model.expanded, thread] }),
    ClickedCopyPath: ($, { path }) => $.evolve({ menu: '' }).run(CopyPath.make({ path })),
    Copied: ($, { message }) => $.evolve({ notice: message }),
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
          subtitle: 'Every thread workspace: what it changed and what it would integrate into its base.',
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

/** The workspace list on Effect UI: its Commands read, integrate and remove through the page's connection. */
const component = WorkspacesNoDeps.pipe(
  Component.provide([
    LoadWorkspaces.layer,
    LoadDiff.layer,
    Integrate.layer,
    Remove.layer,
    CopyPath.layer,
    AskConfirm.layer.pipe(Layer.provide(PageDialog.layer)),
  ]),
)

export default { component, events: IslandEvents } satisfies IslandModule
