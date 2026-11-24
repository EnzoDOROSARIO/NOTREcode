import { defineOperation } from '@maocode/kernel'
import { Diagnostic } from '@maocode/tools-core/contracts'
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

export const FormatSettings = Schema.Struct({
  /** Defaults to true: formatting is local and fast. */
  enabled: Schema.optionalKey(Schema.Boolean),
  /** Detect oxfmt, prettier, biome, gofmt, rustfmt and ruff from package.json and config files. Defaults to true. */
  detect: Schema.optionalKey(Schema.Boolean),
  /** Kills a formatter that runs longer. Defaults to 10 s. */
  timeoutMs: Schema.optionalKey(Positive),
  /** Extra formatters; they win over a detected one for the same extension. */
  formatters: Schema.optionalKey(Schema.Array(FormatterSpec)),
})
export type FormatSettings = typeof FormatSettings.Type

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

export const DiagnosticsSettings = Schema.Struct({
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
})
export type DiagnosticsSettings = typeof DiagnosticsSettings.Type

export const CodeIntelSettings = Schema.Struct({
  /** Decorates tools-core's file mutations (format, then diagnostics). Defaults to true. */
  fileMutations: Schema.optionalKey(Schema.Boolean),
  formatting: Schema.optionalKey(FormatSettings),
  diagnostics: Schema.optionalKey(DiagnosticsSettings),
  /** Language servers; an entry with the same `language` replaces that default. */
  servers: Schema.optionalKey(Schema.Array(LanguageServerSpec)),
  /** Language whose server answers `code.symbols`. Defaults to `typescript`. */
  symbolsLanguage: Schema.optionalKey(Schema.String),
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

export const SymbolKind = Schema.Literals(symbolKinds)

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

export const codeIntelOperations = [codeDiagnostics, codeSymbols] as const

/** Defaults shared by the plugin and its operations. */
export const defaults = {
  formatTimeoutMs: 10_000,
  diagnosticsTimeoutMs: 3_000,
  startTimeoutMs: 5_000,
  diagnosticsLimit: 20,
  diagnosticsMaxFiles: 5,
  symbolsLimit: 20,
  symbolsLanguage: 'typescript',
} as const
