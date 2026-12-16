import { defineOperation } from '@notrecode/kernel/operation'
import { Diagnostic, fsApplyPatch } from '@notrecode/tools-core/contracts'
import { Schema } from 'effect'

const Positive = Schema.Int.check(Schema.isGreaterThanOrEqualTo(1))

/** A formatter or language server that could not start or answer. Internal: the operations report instead of failing. */
export class CodeIntelFailure extends Schema.TaggedError<CodeIntelFailure>()('CodeIntelFailure', {
  message: Schema.String,
  /** The language server or formatter involved, when one was. */
  server: Schema.NullOr(Schema.String),
  hint: Schema.String,
}) {}

export const FormatterSpec = Schema.Struct({
  /** Names the formatter in `formatError`; defaults to `custom`. */
  name: Schema.optionalKey(Schema.String),
  /** Extensions with a leading dot (`.ts`, `.tsx`), matched case-insensitively. */
  extensions: Schema.Array(Schema.String).check(Schema.isMinLength(1)),
  /** argv; `$FILE` is replaced with the file's absolute path. Never run through a shell. */
  command: Schema.Array(Schema.String).check(Schema.isMinLength(1)),
  environment: Schema.optionalKey(Schema.Record(Schema.String, Schema.String)),
})
export type FormatterSpec = typeof FormatterSpec.Type

const FormatSettings = Schema.Struct({
  /** Defaults to true: formatting is local and fast. */
  enabled: Schema.optionalKey(Schema.Boolean),
  /** Detect oxfmt, prettier, biome, gofmt, rustfmt and ruff from package.json and config files. Defaults to true. */
  detect: Schema.optionalKey(Schema.Boolean),
  /** Kills a formatter that runs longer. Defaults to 10 s. */
  timeoutMs: Schema.optionalKey(Positive),
  /** Extra formatters; they win over a detected one for the same extension. */
  formatters: Schema.optionalKey(Schema.Array(FormatterSpec)),
})

export const LanguageServerSpec = Schema.Struct({
  /** Server family, e.g. `typescript` or `python`. Also the key that makes a configured entry replace the default. */
  language: Schema.String,
  /** Skips this language without removing the entry. */
  disabled: Schema.optionalKey(Schema.Boolean),
  extensions: Schema.optionalKey(Schema.Array(Schema.String).check(Schema.isMinLength(1))),
  /** argv that speaks LSP on stdio. Required for a language without a built-in default. */
  command: Schema.optionalKey(Schema.Array(Schema.String).check(Schema.isMinLength(1))),
  environment: Schema.optionalKey(Schema.Record(Schema.String, Schema.String)),
  /** Sent as `initializationOptions`. */
  initializationOptions: Schema.optionalKey(Schema.Json),
  /** Extension → LSP `languageId`, for servers that distinguish dialects (typescriptreact). */
  languageIds: Schema.optionalKey(Schema.Record(Schema.String, Schema.String)),
})
export type LanguageServerSpec = typeof LanguageServerSpec.Type

const DiagnosticsSettings = Schema.Struct({
  /** Defaults to true. Servers start lazily, on the first edited file that matches. */
  enabled: Schema.optionalKey(Schema.Boolean),
  /** How long one file waits for `publishDiagnostics` after the change. Defaults to 1500 ms. */
  timeoutMs: Schema.optionalKey(Positive),
  /** How long a server may take to answer `initialize`. Defaults to 5000 ms. */
  startTimeoutMs: Schema.optionalKey(Positive),
  /** Diagnostics kept per tool result, errors first. Defaults to 20. */
  limit: Schema.optionalKey(Positive),
  /** Files per mutation that get checked, so a large patch stays bounded. Defaults to 5. */
  maxFiles: Schema.optionalKey(Positive),
  /** Language servers alive at once; starting one more stops the least recently used. Defaults to 2. */
  maxServers: Schema.optionalKey(Positive),
  /** A server nobody asked for this long is stopped; the next edit starts it again. Defaults to 600000 ms. */
  idleTimeoutMs: Schema.optionalKey(Positive),
})

export const CodeIntelSettings = Schema.Struct({
  /** Decorates tools-core's file mutations (format, then diagnostics). Defaults to true. */
  fileMutations: Schema.optionalKey(Schema.Boolean).annotate({
    description: "Decorates tools-core's file mutations (format, then diagnostics). Defaults to true.",
  }),
  formatting: Schema.optionalKey(FormatSettings),
  diagnostics: Schema.optionalKey(DiagnosticsSettings),
  /** Language servers; an entry with the same `language` replaces that default. */
  servers: Schema.optionalKey(Schema.Array(LanguageServerSpec)).annotate({
    description: 'Language servers; an entry with the same `language` replaces that default.',
  }),
  /** Language whose server answers `code.symbols`. Defaults to `typescript`. */
  symbolsLanguage: Schema.optionalKey(Schema.String).annotate({ description: 'Language whose server answers `code.symbols`. Defaults to `typescript`.' }),
})
export type CodeIntelSettings = typeof CodeIntelSettings.Type

export const Unchecked = Schema.Struct({
  file: Schema.String,
  /** Why no server answered: no server for the extension, a binary that could not start, or the bounded wait running out. */
  reason: Schema.String,
})
export type Unchecked = typeof Unchecked.Type

export const codeDiagnostics = defineOperation({
  id: 'code.diagnostics',
  kind: 'query',
  description:
    'Language-server diagnostics for workspace files, so errors are visible without a full typecheck: opens the files, changes nothing and waits a bounded time for each server. Starts the matching server lazily (a local `typescript-language-server`, `tsgo --lsp` or `tsrs --lsp`, or the configured command). Diagnostics are sorted errors first and capped; `unchecked` says which files no server answered for and why. Requires a file mutation tool or an explicit call: it spends machine time on language servers.',
  input: Schema.Struct({
    paths: Schema.Array(Schema.String).check(Schema.isMinLength(1)),
    /** Overrides the configured per-file wait for `publishDiagnostics`. */
    timeoutMs: Schema.optionalKey(Positive),
  }),
  output: Schema.Struct({
    diagnostics: Schema.Array(Diagnostic),
    /** Files a server answered for, even when it found nothing. */
    checked: Schema.Array(Schema.String),
    unchecked: Schema.Array(Unchecked),
    /** Diagnostics past the cap were dropped. */
    truncated: Schema.Boolean,
  }),
})

export const symbolKinds = [
  'file',
  'module',
  'namespace',
  'package',
  'class',
  'method',
  'property',
  'field',
  'constructor',
  'enum',
  'interface',
  'function',
  'variable',
  'constant',
  'string',
  'number',
  'boolean',
  'array',
  'object',
  'key',
  'null',
  'enumMember',
  'struct',
  'event',
  'operator',
  'typeParameter',
] as const

const SymbolKind = Schema.Literals(symbolKinds)

export const CodeSymbol = Schema.Struct({
  name: Schema.String,
  kind: SymbolKind,
  /** Workspace-relative, `/`-separated. */
  file: Schema.String,
  /** 1-based. */
  line: Positive,
  /** 1-based. */
  col: Positive,
  container: Schema.NullOr(Schema.String),
})
export type CodeSymbol = typeof CodeSymbol.Type

export const codeSymbols = defineOperation({
  id: 'code.symbols',
  kind: 'query',
  description:
    'Searches workspace symbols through the language server (LSP `workspace/symbol`): functions, types, classes and variables matching `query`, with their file, 1-based line and column. `servers` names the servers asked; `note` explains an empty result (usually no language server). Starts the server lazily.',
  input: Schema.Struct({
    query: Schema.String,
    /** Maximum symbols returned. Defaults to 20. */
    limit: Schema.optionalKey(Positive),
    timeoutMs: Schema.optionalKey(Positive),
  }),
  output: Schema.Struct({
    symbols: Schema.Array(CodeSymbol),
    servers: Schema.Array(Schema.String),
    truncated: Schema.Boolean,
    note: Schema.NullOr(Schema.String),
  }),
})

const DiffCount = Schema.Int.check(Schema.isGreaterThanOrEqualTo(0))

/** One file of a previewed language-server edit, with the diff the caller reviews before applying. */
export const EditFile = Schema.Struct({
  /** Workspace-relative, `/`-separated. */
  path: Schema.String,
  action: Schema.Literals(['add', 'update', 'delete']),
  /** The path a rename moves this file to; null when it stays. */
  movedTo: Schema.NullOr(Schema.String),
  diff: Schema.String,
  additions: DiffCount,
  deletions: DiffCount,
})
export type EditFile = typeof EditFile.Type

/** Why one part of a language-server edit cannot be applied safely; any refusal makes the whole edit unappliable. */
export const EditRefusal = Schema.Struct({
  /** Workspace-relative, `/`-separated; null when no single file is at fault. */
  path: Schema.NullOr(Schema.String),
  reason: Schema.String,
})
export type EditRefusal = typeof EditRefusal.Type

/**
 * What a rename or code action would change, before anything is written. `editHash` is null when the edit is refused or
 * changes nothing, so an apply operation cannot run it; otherwise it pins the exact planned text the apply re-checks.
 */
export const EditPreview = Schema.Struct({
  files: Schema.Array(EditFile),
  refused: Schema.Array(EditRefusal),
  editHash: Schema.NullOr(Schema.String),
  /** True when the edit deletes a file: the apply then needs `allowDelete: true`. */
  deletes: Schema.Boolean,
})
export type EditPreview = typeof EditPreview.Type

/** A rename or code action that could not be applied, with the reason and the recovery path. */
export class CodeEditFailed extends Schema.TaggedError<CodeEditFailed>()('CodeEditFailed', {
  reason: Schema.Literals(['no-server', 'nothing', 'refused', 'stale', 'not-found', 'deletes', 'patch-failed']),
  message: Schema.String,
  hint: Schema.String,
}) {}

/** 1-based target: `col` counts UTF-16 units, so it equals the JavaScript string index + 1. */
const TargetFields = {
  path: Schema.String,
  line: Positive,
  col: Positive,
} as const

const RefactorOutput = Schema.Struct({
  preview: EditPreview,
  servers: Schema.Array(Schema.String),
  note: Schema.NullOr(Schema.String),
})

const ActionItem = Schema.Struct({
  title: Schema.String,
  kind: Schema.NullOr(Schema.String),
  preferred: Schema.Boolean,
  applicable: Schema.Boolean,
  /** Why the action cannot be applied; null when it can. */
  reason: Schema.NullOr(Schema.String),
  preview: Schema.NullOr(EditPreview),
})

export const codeRenamePreview = defineOperation({
  id: 'code.renamePreview',
  kind: 'query',
  description:
    'Previews a language-server rename without changing anything: asks the server for the workspace edit that renames the symbol at a 1-based line and column (UTF-16 units) and answers a per-file diff with an `editHash` instead of writing. Read `files` and `refused` first, then pass the `editHash` to `code.rename`. `refused` says why an edit cannot be applied safely (a stale document version, overlapping edits, CRLF line endings, a path outside the workspace); `editHash` is null then, so nothing can be applied. `note` explains an empty answer, usually no language server or a server without rename support. Starts the matching server lazily.',
  input: Schema.Struct({
    ...TargetFields,
    newName: Schema.String.check(Schema.isMinLength(1)),
    timeoutMs: Schema.optionalKey(Positive),
  }),
  output: RefactorOutput,
})

export const codeRename = defineOperation({
  id: 'code.rename',
  kind: 'mutation',
  description:
    'Runs only when the user asked for the rename. Applies a language-server rename through `fs.applyPatch`, so the approval mode, checkpoints, format and diagnostics finalizers and the workspace diff all see it as one file change. It previews nothing: call `code.renamePreview` first, review its per-file diff, then pass the `editHash` it returned; a workspace that changed since then is refused with reason `stale` instead of applying a stale edit. `allowDelete` is required when the preview says `deletes`, because the edit removes a file; without it the call fails with reason `deletes`. Rename support comes from the language server; the matching server starts lazily.',
  input: Schema.Struct({
    ...TargetFields,
    newName: Schema.String.check(Schema.isMinLength(1)),
    /** The `editHash` from `code.renamePreview`; a different one is refused as stale. */
    editHash: Schema.String,
    /** Required when the preview says `deletes`: never assumed. */
    allowDelete: Schema.optionalKey(Schema.Boolean),
    timeoutMs: Schema.optionalKey(Positive),
  }),
  output: fsApplyPatch.output,
  error: CodeEditFailed,
})

export const codeActions = defineOperation({
  id: 'code.actions',
  kind: 'query',
  description:
    'Lists the language-server code actions for a position (1-based line and column, UTF-16 units), optionally restricted to `only` kinds: quickfixes, organizes and refactors, each with a per-file diff preview and an `applicable` flag. Changes nothing, so it is the review step before `code.applyAction`. An action that cannot be applied says why in `reason`: servers also send bare commands notrecode never executes, disabled actions, and edits that resolve to nothing. `note` explains an empty answer, usually no language server. Starts the matching server lazily.',
  input: Schema.Struct({
    ...TargetFields,
    /** End of the selection; defaults to the caret at `line`/`col`. */
    endLine: Schema.optionalKey(Positive),
    endCol: Schema.optionalKey(Positive),
    /** Restrict to these code-action kinds (`quickfix`, `source.organizeImports`, …). */
    only: Schema.optionalKey(Schema.Array(Schema.String)),
    /** Maximum actions returned. Defaults to 20. */
    limit: Schema.optionalKey(Positive),
    timeoutMs: Schema.optionalKey(Positive),
  }),
  output: Schema.Struct({
    actions: Schema.Array(ActionItem),
    servers: Schema.Array(Schema.String),
    note: Schema.NullOr(Schema.String),
  }),
})

export const codeApplyAction = defineOperation({
  id: 'code.applyAction',
  kind: 'mutation',
  description:
    'Runs only when the user asked for the code action. Applies one action listed by `code.actions` through `fs.applyPatch`, so the approval mode, checkpoints, format and diagnostics finalizers and the workspace diff all see it as one file change. It previews nothing: call `code.actions` first, review the chosen action and its preview, then pass the same `title` and the `editHash` of that preview; a workspace that changed since then is refused with reason `stale`. `allowDelete` is required when the preview says `deletes`, because the action removes a file; without it the call fails with reason `deletes`. A title `code.actions` no longer lists fails with reason `not-found`.',
  input: Schema.Struct({
    ...TargetFields,
    endLine: Schema.optionalKey(Positive),
    endCol: Schema.optionalKey(Positive),
    only: Schema.optionalKey(Schema.Array(Schema.String)),
    /** The action title exactly as `code.actions` reported it. */
    title: Schema.String.check(Schema.isMinLength(1)),
    /** The `editHash` from the chosen action's preview; a different one is refused as stale. */
    editHash: Schema.String,
    /** Required when the preview says `deletes`: never assumed. */
    allowDelete: Schema.optionalKey(Schema.Boolean),
    timeoutMs: Schema.optionalKey(Positive),
  }),
  output: fsApplyPatch.output,
  error: CodeEditFailed,
})

export const codeIntelOperations = [codeDiagnostics, codeSymbols, codeRenamePreview, codeRename, codeActions, codeApplyAction] as const

/** Defaults shared by the plugin and its operations. */
export const defaults = {
  formatTimeoutMs: 10_000,
  diagnosticsTimeoutMs: 3_000,
  startTimeoutMs: 5_000,
  maxServers: 2,
  idleTimeoutMs: 600_000,
  diagnosticsLimit: 20,
  diagnosticsMaxFiles: 5,
  symbolsLimit: 20,
  symbolsLanguage: 'typescript',
  refactorTimeoutMs: 10_000,
  diffLines: 200,
} as const
