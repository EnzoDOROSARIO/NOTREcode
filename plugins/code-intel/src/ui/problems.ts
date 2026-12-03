import { Command, Component, UiSchema } from '@effect/ui'
import { Html } from '@effect/ui/html'
import { Button } from '@effect/ui-kit'
import { css } from '@maocode/design/css'
import { Diagnostic } from '@maocode/tools-core/contracts'
import { IslandEvents, type IslandModule, IslandParams, PluginUrl } from '@maocode/web-plugin'
import { buttonClasses } from '@maocode/web-plugin/button-classes'
import { KernelClient } from '@maocode/web-plugin/client'
import { inlineError, settingsNote, settingsPanel } from '@maocode/web-plugin/design'
import { describeError } from '@maocode/web-plugin/errors'
import { Effect, Schema } from 'effect'
import { Unchecked, codeDiagnostics } from '../contracts.ts'

/**
 * The Problems panel (work order N6): the diagnostics `code.diagnostics` reads, grouped by file, so the errors a thread's
 * change introduced are visible without running a typecheck from the page and without waiting for a tool result to scroll
 * past.
 *
 * An Effect UI island (`effect-ui/island.ts`): it reads through the page's own connection and the shell gives it a panel
 * kind and a palette row from the plugin's `ui-metadata.ts`, never a line in `apps/web`.
 *
 * Which files: the ones the thread changed — every file a writing tool call of that thread named, read from
 * `messages.list`, which every installation has. `reviews.changes` says the same thing with a VCS diff behind it, but it
 * lives in an optional plugin and needs a run id first; the panel names the paths the thread itself wrote, so it works on
 * an installation that never configured a workspace. A file a shell command changed is not in that list: pass it to
 * `mao code diagnostics` for a one-off read.
 *
 * The `threadId` is the panel's parameter, from a host that passes one or from this view's own URL parameter
 * (`PluginUrl`: `?p.problems.threadId=<thread>`); with none the panel has no thread to read and says so, naming the
 * workspace `code.diagnostics` would resolve paths against.
 *
 * Never a typecheck: one `code.diagnostics` call per read, which waits a bounded time for each language server. Refresh
 * re-reads; the operation caps and orders its answer, and the panel draws what it got.
 */

/** A thread's messages, read for the one thing this panel needs: the tool calls that name a file. */
const ThreadToolCalls = Schema.Struct({
  messages: Schema.Array(
    Schema.Struct({
      parts: Schema.Array(
        Schema.Struct({
          _tag: Schema.String,
          tool: Schema.optionalKey(Schema.String),
          input: Schema.optionalKey(Schema.Json),
        }),
      ),
    }),
  ),
  /** The cursor of the next older page: a thread longer than one page still names files this read does not see. */
  next: Schema.NullOr(Schema.Number),
})

/** `workspace.root`: the folder `code.diagnostics` resolves the files against. */
const WorkspaceRoot = Schema.Struct({ root: Schema.String })

/** One page of a thread's messages, newest first: `messages.list` answers at most 500. */
const messagesLimit = 500

/** Tools that only read, whose `path` is not a change. `reviews`' tool-call fallback skips the same set. */
const readOnlyTools = new Set(['fs.read', 'fs.glob', 'fs.grep', 'workspace.root'])

/** The files an agent patch writes: the `*** Add/Update/Delete File:` and `*** Move to:` headers. */
const patchPaths = (patch: string): ReadonlyArray<string> =>
  patch.split('\n').flatMap(line => {
    const found = /^\*\*\* (?:Add File|Update File|Delete File|Move to): (.+)$/u.exec(line.trim())
    return found?.[1] === undefined ? [] : [found[1].trim()]
  })

/** The paths one tool call names: `path`, `paths` and an agent patch's file headers, all workspace-relative. */
const writtenPaths = (tool: string, input: Schema.Json | undefined): ReadonlyArray<string> => {
  if (readOnlyTools.has(tool) || typeof input !== 'object' || input === null || Array.isArray(input)) return []
  const named: Array<string> = []
  for (const [key, value] of Object.entries(input)) {
    const values = Array.isArray(value) ? value : [value]
    for (const item of values) {
      if (typeof item !== 'string') continue
      if (key === 'path' || key === 'paths') named.push(item)
      if (key === 'patch') named.push(...patchPaths(item))
    }
  }
  return named
}

/** Every file the thread's tool calls wrote, in the order they were written, each one once. */
export const filesOf = (
  messages: ReadonlyArray<{
    readonly parts: ReadonlyArray<{ readonly _tag: string; readonly tool?: string | undefined; readonly input?: Schema.Json | undefined }>
  }>,
): ReadonlyArray<string> => {
  const paths = new Set<string>()
  for (const message of messages)
    for (const part of message.parts)
      if (part._tag === 'ToolCall' && part.tool !== undefined) for (const path of writtenPaths(part.tool, part.input)) paths.add(path)
  return [...paths]
}

/** What one read answers: the files to check, or the reason there are none. */
const listed = (input: {
  readonly threadId: string
  readonly root: string
  readonly files: ReadonlyArray<string>
  readonly note: string
}): typeof ProblemsMessage.Type => ProblemsMessage.Listed({ ...input, files: [...input.files] })

export const ProblemsMessage = UiSchema.TaggedEnum({
  /** The files this read will check, with the workspace it resolved and what to do when there are none. */
  Listed: {
    threadId: Schema.String,
    root: Schema.String,
    files: Schema.Array(Schema.String),
    note: Schema.String,
  },
  /** What `code.diagnostics` answered: the diagnostics, the files a server answered for, and the ones none did. */
  Checked: {
    diagnostics: Schema.Array(Diagnostic),
    checked: Schema.Array(Schema.String),
    unchecked: Schema.Array(Unchecked),
    truncated: Schema.Boolean,
  },
  ClickedRefresh: {},
  Failed: { message: Schema.String },
})

/**
 * The files to check: the last run of this thread, and the files that run changed. A thread with no run yet, or a plugin
 * set that cannot say, answers a note naming the next step instead of a failure — nothing is broken, there is just
 * nothing to look at.
 */
export class ListFiles extends Command.Service<ListFiles>()('problems-island/ListFiles', {
  args: { threadId: Schema.String },
  success: ProblemsMessage,
  mode: 'switch',
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* KernelClient
      const params = yield* IslandParams
      const owned = params['threadId'] ?? ''
      return ({ threadId }: { readonly threadId: string }) =>
        Effect.gen(function* () {
          const thread = threadId === '' ? owned : threadId
          const root = yield* client.invokeById('workspace.root', {}).pipe(
            Effect.flatMap(value => Schema.decodeUnknownEffect(WorkspaceRoot)(value)),
            Effect.map(answer => answer.root),
            Effect.orElseSucceed(() => ''),
          )
          const where = root === '' ? 'this installation' : root
          if (thread === '')
            return listed({
              threadId: '',
              root,
              files: [],
              note: `This panel checks the files a thread changed, and it was opened with no thread. Open it from a thread (\`?p.problems.threadId=<thread>\`), or run \`mao code diagnostics <file…>\` in ${where}.`,
            })
          const page = yield* client
            .invokeById('messages.list', { thread, order: 'desc', limit: messagesLimit })
            .pipe(Effect.flatMap(value => Schema.decodeUnknownEffect(ThreadToolCalls)(value)))
          const files = filesOf(page.messages)
          if (files.length === 0)
            return listed({
              threadId: thread,
              root,
              files: [],
              note: `No tool call of this thread wrote a file yet, so there is nothing to check: run \`mao code diagnostics <file…>\` in ${where} for files you name.`,
            })
          return listed({ threadId: thread, root, files, note: '' })
        }).pipe(
          Effect.match({
            onSuccess: message => message,
            onFailure: error => ProblemsMessage.Failed({ message: describeError(error) }),
          }),
        )
    }),
  )
}

/** `code.diagnostics`: one bounded read per file, never a typecheck, and never a page-side wait on a server that is down. */
export class CheckFiles extends Command.Service<CheckFiles>()('problems-island/CheckFiles', {
  args: { paths: Schema.Array(Schema.String) },
  success: ProblemsMessage,
}) {
  static readonly layer = this.toLayer(
    Effect.gen(function* () {
      const client = yield* KernelClient
      return ({ paths }: { readonly paths: ReadonlyArray<string> }) =>
        client.invoke(codeDiagnostics, { paths: [...paths] }).pipe(
          Effect.match({
            onSuccess: answer =>
              ProblemsMessage.Checked({
                diagnostics: [...answer.diagnostics],
                checked: [...answer.checked],
                unchecked: [...answer.unchecked],
                truncated: answer.truncated,
              }),
            onFailure: error => ProblemsMessage.Failed({ message: describeError(error) }),
          }),
        )
    }),
  )
}

const styles = {
  bar: css.class({ display: 'flex', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', gap: 1.5 }),
  list: css.class({ margin: 0, padding: 0, borderWidth: '1px', borderStyle: 'solid', borderColor: 'border', borderRadius: 'lg', listStyle: 'none' }),
  group: css.class({
    display: 'flex',
    flexDirection: 'column',
    gap: 1,
    paddingBlock: 1.25,
    paddingInline: 1.75,
    '& + &': { borderTopWidth: '1px', borderTopStyle: 'solid', borderTopColor: 'border' },
  }),
  path: css.class({ fontFamily: 'mono', fontSize: 'sm', fontWeight: 'medium', overflowWrap: 'anywhere' }),
  rows: css.class({ margin: 0, padding: 0, listStyle: 'none', display: 'flex', flexDirection: 'column', gap: 1 }),
  problem: css.class({ display: 'flex', gap: 1.5, alignItems: 'baseline', fontSize: 'sm', flexWrap: 'wrap' }),
  position: css.class({ fontFamily: 'mono', fontSize: 'xs', color: 'fg-muted', fontVariantNumeric: 'tabular-nums' }),
  word: css.class({ fontSize: 'xs', fontWeight: 'medium', textTransform: 'lowercase' }),
  /** The shared status words: an error, a warning, and everything else quiet (info, hint). */
  error: css.class({ color: 'danger-ink' }),
  warning: css.class({ color: 'warning-ink' }),
  quiet: css.class({ color: 'fg-muted' }),
  message: css.class({ flex: '1 1 14rem', minWidth: 0, overflowWrap: 'anywhere' }),
  unchecked: css.class({ margin: 0, padding: 0, listStyle: 'none', display: 'flex', flexDirection: 'column', gap: 0.5, fontSize: 'sm', color: 'fg-muted' }),
}

const ProblemsModel = Schema.Struct({
  /** The thread whose change set was read; `''` when the panel has none. */
  threadId: Schema.String,
  /** The workspace `code.diagnostics` resolves the paths against, `''` until it answered. */
  root: Schema.String,
  /** The files this panel last asked about: what Refresh asks about again. */
  files: Schema.Array(Schema.String),
  diagnostics: Schema.Array(Diagnostic),
  /** Files a language server answered for, even when it found nothing. */
  checked: Schema.Array(Schema.String),
  /** Files no server answered for, and why: never silently clean. */
  unchecked: Schema.Array(Unchecked),
  truncated: Schema.Boolean,
  /** What to do when there is nothing to check: the panel's one line, never a dead end. */
  note: Schema.String,
  busy: Schema.Boolean,
  error: Schema.String,
})

type ProblemsModel = typeof ProblemsModel.Type
type ProblemRow = typeof Diagnostic.Type

const ProblemsDef = Html.component({ name: 'Problems', model: ProblemsModel, message: ProblemsMessage, events: IslandEvents })

/** Diagnostic severities and the one class each draws with. */
const wordClass = (severity: ProblemRow['severity']): string =>
  severity === 'error' ? `${styles.word} ${styles.error}` : severity === 'warning' ? `${styles.word} ${styles.warning}` : `${styles.word} ${styles.quiet}`

/**
 * Diagnostics grouped by file, in the order `code.diagnostics` answered them: errors first, so the file the reader has to
 * fix before the others is the one drawn first, and inside a file line then column.
 */
export const byFile = (diagnostics: ReadonlyArray<ProblemRow>): ReadonlyArray<{ readonly file: string; readonly rows: ReadonlyArray<ProblemRow> }> => {
  const order: Array<string> = []
  const groups = new Map<string, Array<ProblemRow>>()
  for (const diagnostic of diagnostics) {
    const known = groups.get(diagnostic.file)
    if (known === undefined) {
      order.push(diagnostic.file)
      groups.set(diagnostic.file, [diagnostic])
    } else known.push(diagnostic)
  }
  return order.map(file => ({ file, rows: groups.get(file) ?? [] }))
}

/** The files a read reported, as a person reads them: the first few, then a count. */
const someFiles = (files: ReadonlyArray<string>): string =>
  files.length <= 3 ? files.join(', ') : `${files.slice(0, 3).join(', ')} and ${files.length - 3} more`

/** One file's group: its path, then one row per diagnostic with position, the shared severity word and the message. */
const groupView = ProblemsDef.fragment((h, _model: ProblemsModel, group: { readonly file: string; readonly rows: ReadonlyArray<ProblemRow> }) =>
  h.li
    .attr('data-problems-file', group.file)
    .class(styles.group)
    .children(
      h.span.attr('data-problems-file-path', group.file).class(styles.path).children(group.file),
      h.ul
        .attr('data-problems-file-rows', group.file)
        .class(styles.rows)
        .children(
          ...group.rows.map(row =>
            h.li
              .attr('data-problem', `${group.file}:${String(row.line)}:${String(row.col)}`)
              .attr('data-problem-severity', row.severity)
              .class(styles.problem)
              .children(
                h.span
                  .attr('data-problem-position', '')
                  .class(styles.position)
                  .children(`${String(row.line)}:${String(row.col)}`),
                h.span.attr('data-problem-word', '').class(wordClass(row.severity)).children(` ${row.severity} `),
                h.span.class(styles.message).children(row.message),
              ),
          ),
        ),
    ),
)

/** What an empty answer says: which files were checked, which ones no server answered for, and what to do next. */
const emptyView = ProblemsDef.fragment((h, model: ProblemsModel) => {
  // Only a read that found nothing says so: a read still in flight, a failed read and a read with nothing to check have
  // their own line.
  if (model.busy || model.error !== '' || model.note !== '' || model.files.length === 0 || model.diagnostics.length > 0) return []
  const where = model.root === '' ? 'this workspace' : model.root
  return h.p
    .attr('id', 'problems-empty')
    .attr('data-problems-empty', '')
    .class(settingsNote)
    .children(
      model.checked.length === 0
        ? `No language server answered for the ${String(model.files.length)} file(s) this thread changed in ${where}: ${someFiles(model.files)}. Install one, or configure \`code-intel.servers\`, then Refresh.`
        : `No diagnostics in ${String(model.checked.length)} of ${String(model.files.length)} file(s) checked in ${where}: ${someFiles(model.checked)}.`,
    )
})

export const ProblemsNoDeps = ProblemsDef.make({
  init: $ =>
    $.set({ threadId: '', root: '', files: [], diagnostics: [], checked: [], unchecked: [], truncated: false, note: '', busy: true, error: '' }).run(
      ListFiles.make({ threadId: '' }),
    ),
  update: {
    // A fresh list replaces what the panel showed, and asks `code.diagnostics` about it at once: one press, one read.
    Listed: ($, { threadId, root, files, note }) => {
      const settled = $.evolve({
        threadId,
        root,
        files: [...files],
        diagnostics: [],
        checked: [],
        unchecked: [],
        truncated: false,
        note,
        error: '',
        busy: files.length > 0,
      })
      return files.length === 0 ? settled : settled.run(CheckFiles.make({ paths: [...files] }))
    },
    Checked: ($, { diagnostics, checked, unchecked, truncated }) =>
      $.evolve({ diagnostics: [...diagnostics], checked: [...checked], unchecked: [...unchecked], truncated, note: '', error: '', busy: false }),
    ClickedRefresh: ($, _message) => $.evolve({ busy: true, error: '' }).run(ListFiles.make({ threadId: $.model.threadId })),
    Failed: ($, { message }) => $.evolve({ busy: false, error: message }),
  },
  view: (h, model) => {
    const groups = byFile(model.diagnostics)
    return h.section
      .attr('id', 'problems-panel')
      .attr('aria-busy', String(model.busy))
      .class(settingsPanel)
      .children(
        h.div.class(styles.bar).children(
          h.p
            .attr('id', 'problems-scope')
            .attr('data-problems-scope', '')
            .attr('role', 'status')
            .class(settingsNote)
            .children(
              // A read in flight claims nothing: the count it would draw is the previous read's, or none at all.
              model.busy
                ? model.files.length === 0
                  ? 'Reading the files this thread changed…'
                  : `Checking ${String(model.files.length)} file(s)…`
                : model.files.length === 0
                  ? 'No file to check yet.'
                  : `${String(model.diagnostics.length)} problem(s) in ${String(model.checked.length)} of ${String(model.files.length)} file(s)${model.root === '' ? '' : ` · ${model.root}`}`,
            ),
          Button(h, { props: { type: 'button', disabled: model.busy }, onPress: ProblemsMessage.ClickedRefresh() })
            .attr('data-problems-action', 'refresh')
            .class(buttonClasses.secondarySm)
            .children('Refresh'),
        ),
        model.error === ''
          ? h.p.attr('id', 'problems-error').attr('data-problems-error', '')
          : h.p.attr('id', 'problems-error').attr('data-problems-error', '').attr('role', 'alert').class(inlineError).children(model.error),
        model.note === '' ? [] : h.p.attr('id', 'problems-note').attr('data-problems-note', '').class(settingsNote).children(model.note),
        groups.length === 0
          ? []
          : h.ul
              .attr('id', 'problems-list')
              .attr('data-problems-list', '')
              .class(styles.list)
              .children(...groups.map(group => groupView(h, model, group))),
        emptyView(h, model),
        model.truncated
          ? h.p
              .attr('id', 'problems-truncated')
              .attr('data-problems-truncated', '')
              .class(settingsNote)
              .children('More problems than one read keeps, errors first: fix these, then Refresh for the rest.')
          : [],
        model.unchecked.length === 0
          ? []
          : h.ul
              .attr('id', 'problems-unchecked')
              .attr('data-problems-unchecked-list', '')
              .class(styles.unchecked)
              .children(
                ...model.unchecked.map(entry => h.li.attr('data-problems-unchecked', entry.file).children(`${entry.file} — no answer: ${entry.reason}`)),
              ),
      )
  },
})

/** What the panel tells the shell: the one upward event an island has (`effect-ui/island.ts`). */
export const ProblemsEvents = IslandEvents

/** The URL parameters this view owns: the thread whose change set it checks, so a link to it is shareable. */
export const urlParams = PluginUrl.declare({ threadId: Schema.optionalKey(Schema.String) })

/** The Problems panel on Effect UI: its reads run through the page's own connection. */
export const Problems = ProblemsNoDeps.pipe(Component.provide([ListFiles.layer, CheckFiles.layer], { local: true }))

export default { component: Problems, events: ProblemsEvents, urlParams } satisfies IslandModule
