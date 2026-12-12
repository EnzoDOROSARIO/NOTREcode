import { type ScreenRow, type ScreenSpec, ScreenSpecs } from '@notrecode/cli-plugin/tui'
import { Diagnostic } from '@notrecode/tools-core/contracts'
import { Option, Schema } from 'effect'

/**
 * The Problems screen: the language servers' answers about the files the open thread wrote, grouped by file, so the errors
 * an agent's edit introduced are one `/problems` away without running a typecheck. The web panel of the same data is
 * `ui/problems.ts`.
 *
 * Which files: the ones the thread wrote. Each `fs.write`, `fs.edit` or `fs.applyPatch` it made answers with the
 * `diagnostics` code-intel's finalizer attached (`MutationFeedback` in `@notrecode/tools-core/contracts`), and the agent loop
 * stores that answer as the tool result, so `messages.list` — an operation every installation has — holds what the servers
 * said. The last answer per file wins: a file written twice shows the second write's problems, and a clean write clears
 * the file. A file a shell command changed was never opened by the plugin: `notre code diagnostics <path>` reads it once.
 *
 * Enter reads the picked file again through `code.diagnostics`, which prints every problem of that file whole with its
 * position, and says which server did not answer. `/` narrows to the paths a person names (`src/app.ts src/lib/util.ts`,
 * space-separated) and reads those again the same way: the list is the servers' own answer, never a guess about a
 * document nothing reopened.
 */

/** One page of a thread, newest first: the parts this screen reads are the tool results. */
const ThreadPage = Schema.Struct({
  messages: Schema.Array(Schema.Struct({ parts: Schema.Array(Schema.Struct({ _tag: Schema.String, output: Schema.optionalKey(Schema.Json) })) })),
  /** The cursor of the next older page: a thread longer than one read names files this one does not see. */
  next: Schema.NullOr(Schema.Number),
})

/**
 * What a file mutation answers once code-intel's finalizer ran: the file it touched and the diagnostics the matching
 * server published for it, capped and ordered errors first.
 */
const MutationFeedback = Schema.Struct({
  path: Schema.optionalKey(Schema.String),
  paths: Schema.optionalKey(Schema.Array(Schema.String)),
  files: Schema.optionalKey(Schema.Array(Schema.String)),
  diagnostics: Schema.optionalKey(Schema.Array(Diagnostic)),
})

/** `code.diagnostics`: the same answer for the files a person names here. */
const Diagnosis = Schema.Struct({
  diagnostics: Schema.Array(Diagnostic),
  checked: Schema.Array(Schema.String),
  unchecked: Schema.Array(Schema.Struct({ file: Schema.String, reason: Schema.String })),
  truncated: Schema.Boolean,
})

const mutation = Schema.decodeUnknownOption(MutationFeedback)

/** Every page a thread's read holds, newest first: one page of 500 is the most `messages.list` answers at once. */
const messagesLimit = 500

/** The glyph a reader scans for first; the severity word follows it in the row. */
const glyphs = { error: '✖', warning: '⚠', info: 'ℹ', hint: '·' } satisfies Record<Schema.Schema.Type<typeof Diagnostic>['severity'], string>

const severityRank = { error: 0, warning: 1, info: 2, hint: 3 } satisfies Record<Schema.Schema.Type<typeof Diagnostic>['severity'], number>

/** What a row's keys read: the file to read again, and whether there is one at all. */
const RowKey = Schema.Struct({ file: Schema.NullOr(Schema.String) })

/** What the empty row says when a key has nothing to read, and what fills it. */
const NOTHING_WRITTEN = 'nothing to read yet: `notre code diagnostics <path>` reads any file once, and this row stands for no file a server answered for'

const fileOf = (row: ScreenRow): string => {
  const { file } = ScreenSpecs.decode(RowKey, row.data)
  if (file === null) throw new Error(NOTHING_WRITTEN)
  return file
}

/**
 * The diagnostics a thread's tool results carry, newest answer per file only: a mutation names the files it touched and
 * reports what the server said about each, so a later clean write drops the problems an earlier one had.
 */
const problemsOf = (output: Schema.Json): ReadonlyArray<Schema.Schema.Type<typeof Diagnostic>> => {
  const page = ScreenSpecs.decode(ThreadPage, output)
  const latest = new Map<string, ReadonlyArray<Schema.Schema.Type<typeof Diagnostic>>>()
  // Oldest first, so the newest write of a file is the one left standing.
  for (const message of [...page.messages].reverse()) {
    for (const part of message.parts) {
      if (part._tag !== 'ToolResult' || part.output === undefined) continue
      const feedback = Option.getOrUndefined(mutation(part.output))
      if (feedback === undefined) continue
      const reported = feedback.diagnostics ?? []
      const touched = new Set([
        ...(feedback.path === undefined ? [] : [feedback.path]),
        ...(feedback.paths ?? []),
        ...(feedback.files ?? []),
        ...reported.map(diagnostic => diagnostic.file),
      ])
      for (const file of touched)
        latest.set(
          file,
          reported.filter(diagnostic => diagnostic.file === file),
        )
    }
  }
  return [...latest.values()]
    .flat()
    .sort(
      (left, right) =>
        severityRank[left.severity] - severityRank[right.severity] || left.file.localeCompare(right.file) || left.line - right.line || left.col - right.col,
    )
}

/** One row per problem, grouped by file: which file and where, how bad it is and what the server said. */
const rowsOf = (diagnostics: ReadonlyArray<Schema.Schema.Type<typeof Diagnostic>>): ReadonlyArray<ScreenRow> =>
  diagnostics.map(diagnostic => ({
    key: `${diagnostic.file}:${String(diagnostic.line)}:${String(diagnostic.col)}`,
    label: `${glyphs[diagnostic.severity]} ${diagnostic.file}:${String(diagnostic.line)}:${String(diagnostic.col)} ${diagnostic.message}`,
    detail: diagnostic.severity,
    section: diagnostic.file,
    data: { file: diagnostic.file },
  }))

/** A thread nothing was found in: a row says so, and the detail says what "nothing" was read in. */
const nothingFound: ScreenRow = {
  key: 'nothing',
  label: 'no problems: the servers found none',
  detail: 'in the files this thread wrote',
  section: '',
  data: { file: null },
}

const rows = (output: Schema.Json): ReadonlyArray<ScreenRow> => {
  const problems = problemsOf(output)
  return problems.length === 0 ? [nothingFound] : rowsOf(problems)
}

/** The rows a narrowed read draws: the same groups, from `code.diagnostics`' own answer. */
const diagnosisRows = (output: Schema.Json): ReadonlyArray<ScreenRow> => {
  const diagnosis = ScreenSpecs.decode(Diagnosis, output)
  const rows = rowsOf(diagnosis.diagnostics)
  const unchecked = diagnosis.unchecked.map(entry => ({
    key: `unchecked:${entry.file}`,
    label: `? ${entry.file} ${entry.reason}`,
    detail: 'no language server answered · install one, or set it in `notre config get code-intel.servers`, then Enter reads it again',
    section: entry.file,
    data: { file: entry.file },
  }))
  if (rows.length > 0 || unchecked.length > 0) return [...rows, ...unchecked]
  return [
    {
      key: 'clean',
      label: `no problems: the language server found nothing in ${String(diagnosis.checked.length)} file(s)`,
      detail: diagnosis.checked.join(' '),
      section: '',
      data: { file: null },
    },
  ]
}

/** What Enter shows: every problem of the file whole, with its position, then the files no server answered for. */
const readText = (output: Schema.Json): string => {
  const diagnosis = ScreenSpecs.decode(Diagnosis, output)
  return [
    ...diagnosis.diagnostics.map(
      diagnostic => `${diagnostic.file}:${String(diagnostic.line)}:${String(diagnostic.col)} ${diagnostic.severity} ${diagnostic.message}`,
    ),
    ...(diagnosis.diagnostics.length === 0 && diagnosis.checked.length > 0
      ? [`no diagnostics in ${String(diagnosis.checked.length)} file(s): ${diagnosis.checked.join(' ')}`]
      : []),
    ...diagnosis.unchecked.map(entry => `unchecked ${entry.file}: ${entry.reason}`),
    ...(diagnosis.truncated ? ['more diagnostics than one read keeps, errors first: fix these, then Enter again'] : []),
  ].join('\n')
}

/** The paths a person typed into `/`, space-separated, as `code.diagnostics` takes them. */
const pathsOf = (query: string): ReadonlyArray<string> => query.split(/\s+/u).filter(part => part !== '')

/** The language servers' answers for the files the open thread wrote, with Enter and `/` reading a file again live. */
const problemsScreen: ScreenSpec = {
  id: 'problems',
  title: 'Problems',
  slash: 'problems',
  // Newest first, so a long thread's recent writes are the ones read; the rows put them back in order.
  load: { operation: 'messages.list', input: context => ({ thread: context.thread ?? '', order: 'desc', limit: messagesLimit }) },
  filter: { operation: 'code.diagnostics', input: query => ({ paths: pathsOf(query) }), rows: diagnosisRows },
  when: model => model.channel === 'local' || (model.tools ?? []).some(tool => tool.operation === 'code.diagnostics'),
  rows,
  actions: [
    {
      key: 'return',
      label: 'Read this file again',
      operation: 'code.diagnostics',
      input: row => ({ paths: [fileOf(row)] }),
      confirm: false,
      after: 'result',
      format: readText,
    },
  ],
}

/** The `./tui/problems` module `notrecode.tui` declares: the TUI loads it the first time `/problems` opens. */
export default problemsScreen
