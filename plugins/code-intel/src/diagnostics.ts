import type { InvokeError } from '@notrecode/kernel/errors'
import { Diagnostic } from '@notrecode/tools-core/contracts'
import { Effect, FileSystem, Path } from 'effect'
import { type CodeSymbol, type CodeIntelSettings, defaults, symbolKinds, type Unchecked } from './contracts.ts'
import type { PublishedDiagnostic } from './lsp/client.ts'
import type { ServerPool } from './lsp/servers.ts'
import { WorkspacePaths } from './workspace.ts'

const textLimitBytes = 1_000_000
const severityRank = { error: 0, warning: 1, info: 2, hint: 3 } satisfies Record<Diagnostic['severity'], number>

interface DiagnosedFile {
  readonly absolute: string
  readonly relative: string
}

export interface DiagnosisRequest {
  readonly pool: ServerPool
  readonly fs: FileSystem.FileSystem
  readonly path: Path.Path
  readonly root: string
  readonly files: ReadonlyArray<DiagnosedFile>
  readonly timeoutMs: number
  readonly limit: number
}

export interface Diagnosis {
  readonly diagnostics: ReadonlyArray<Diagnostic>
  readonly checked: ReadonlyArray<string>
  readonly unchecked: ReadonlyArray<Unchecked>
  readonly truncated: boolean
}

export interface CodeOperationDeps {
  readonly pool: ServerPool
  readonly fs: FileSystem.FileSystem
  readonly path: Path.Path
  readonly settings: CodeIntelSettings
}

const toDiagnostic = (input: { readonly file: string; readonly published: PublishedDiagnostic }): Diagnostic => ({
  file: input.file,
  line: input.published.line,
  col: input.published.col,
  severity: input.published.severity,
  message: input.published.message,
})

const diagnosisOf = (input: {
  readonly pool: ServerPool
  readonly fs: FileSystem.FileSystem
  readonly path: Path.Path
  readonly root: string
  readonly timeoutMs: number
  readonly file: DiagnosedFile
}) =>
  Effect.gen(function* () {
    const found = yield* input.pool.clientForFile({ root: input.root, file: input.file.absolute })
    if (found._tag === 'Unavailable') return { unchecked: { file: input.file.relative, reason: found.reason }, diagnostics: [], checked: false }
    const text = yield* WorkspacePaths.readSmallText({ fs: input.fs, absolute: input.file.absolute, limitBytes: textLimitBytes })
    if (text === undefined)
      return {
        unchecked: { file: input.file.relative, reason: 'the file is missing or larger than 1 MiB, so the server could not read it' },
        diagnostics: [],
        checked: false,
      }
    const uri = yield* WorkspacePaths.uriOf({ path: input.path, absolute: input.file.absolute })
    const languageId = found.server.languageIds[input.path.extname(input.file.absolute).toLowerCase()] ?? found.server.language
    const outcome = yield* found.client.diagnostics({ uri, languageId, text, timeoutMs: input.timeoutMs }).pipe(
      Effect.map(published => ({ answered: published.answered, diagnostics: published.diagnostics, reason: published.reason })),
      Effect.catch(error => Effect.succeed({ answered: false, diagnostics: [], reason: `${error.message}. ${error.hint}` })),
    )

    if (!outcome.answered)
      return {
        unchecked: { file: input.file.relative, reason: outcome.reason ?? `the server did not answer within ${input.timeoutMs} ms` },
        diagnostics: [],
        checked: false,
      }
    return {
      unchecked: undefined,
      diagnostics: outcome.diagnostics.map(diagnostic => toDiagnostic({ file: input.file.relative, published: diagnostic })),
      checked: true,
    }
  })

const pathFromUri = (uri: string): string | undefined => {
  if (!uri.startsWith('file:')) return undefined
  return decodeURIComponent(new URL(uri).pathname)
}

const kindOf = (kind: number): CodeSymbol['kind'] => symbolKinds[kind - 1] ?? 'variable'

const timeoutOf = (deps: CodeOperationDeps, requested: number | undefined) => requested ?? deps.settings.diagnostics?.timeoutMs ?? defaults.diagnosticsTimeoutMs

/**
 * Why nothing could be looked up. The one failure these reports can meet is `workspace.root` not answering (no tools-core
 * workspace in this kernel), and both operations report instead of failing, so the answer says that instead of dying.
 */
const rootUnavailable = (error: InvokeError) =>
  `the workspace root is unavailable (${error._tag}), so nothing was checked: load the workspace plugin (notre plugins list) and retry`

/** Language-server queries over the shared pool: diagnostics after a change, and workspace symbol search. */
export class Diagnostics {
  /** Errors first, then file, line and column: the model reads the top of the list. */
  static order(input: { readonly diagnostics: ReadonlyArray<Diagnostic>; readonly limit: number }) {
    const sorted = [...input.diagnostics].sort(
      (left, right) =>
        severityRank[left.severity] - severityRank[right.severity] || left.file.localeCompare(right.file) || left.line - right.line || left.col - right.col,
    )
    return { diagnostics: sorted.slice(0, input.limit), truncated: sorted.length > input.limit }
  }

  /** Asks the server matching each file; a file no server answers for is reported, never silently clean. */
  static diagnoseFiles(input: DiagnosisRequest): Effect.Effect<Diagnosis> {
    return Effect.gen(function* () {
      const results = yield* Effect.forEach(
        input.files,
        file => diagnosisOf({ pool: input.pool, fs: input.fs, path: input.path, root: input.root, timeoutMs: input.timeoutMs, file }),
        { concurrency: 1 },
      )

      const ordered = Diagnostics.order({ diagnostics: results.flatMap(result => result.diagnostics), limit: input.limit })
      return {
        diagnostics: ordered.diagnostics,
        checked: input.files.filter((_file, index) => results[index]?.checked === true).map(file => file.relative),
        unchecked: results.flatMap(result => (result.unchecked === undefined ? [] : [result.unchecked])),
        truncated: ordered.truncated,
      }
    })
  }

  static toSymbols(input: {
    readonly root: string
    readonly path: Path.Path
    readonly symbols: ReadonlyArray<{
      readonly name: string
      readonly kind: number
      readonly uri: string
      readonly line: number
      readonly col: number
      readonly container: string | undefined
    }>
    readonly limit: number
  }) {
    const mapped = input.symbols.flatMap(symbol => {
      const absolute = pathFromUri(symbol.uri)
      if (absolute === undefined) return []
      const located = WorkspacePaths.locate({ root: input.root, path: input.path, file: absolute })
      if (located === undefined) return []
      return [
        {
          name: symbol.name,
          kind: kindOf(symbol.kind),
          file: located.relative,
          line: symbol.line,
          col: symbol.col,
          container: symbol.container ?? null,
        },
      ]
    })
    return { symbols: mapped.slice(0, input.limit), truncated: mapped.length > input.limit }
  }

  /** `code.diagnostics`: locate each path, ask its server, order and cap. Never fails; unanswerable files are reported. */
  static run(deps: CodeOperationDeps, input: { readonly paths: ReadonlyArray<string>; readonly timeoutMs?: number | undefined }) {
    return Effect.gen(function* () {
      const root = yield* WorkspacePaths.rootOf
      const located = yield* Effect.forEach(input.paths, file => Effect.sync(() => WorkspacePaths.locate({ root, path: deps.path, file })), {
        concurrency: 'unbounded',
      })
      const files = located.flatMap(found => (found === undefined ? [] : [found]))
      const filesLimit = deps.settings.diagnostics?.maxFiles ?? defaults.diagnosticsMaxFiles
      const limited = files.slice(0, filesLimit)
      const diagnosis = yield* Diagnostics.diagnoseFiles({
        pool: deps.pool,
        fs: deps.fs,
        path: deps.path,
        root,
        files: limited,
        timeoutMs: timeoutOf(deps, input.timeoutMs),
        limit: deps.settings.diagnostics?.limit ?? defaults.diagnosticsLimit,
      })

      const reasons = new Map(diagnosis.unchecked.map(entry => [entry.file, entry.reason]))
      const limitedFiles = new Set(limited.map(file => file.relative))
      // One unchecked entry per input path, in input order, so the model can map the answer back.
      const unchecked: ReadonlyArray<Unchecked> = input.paths.flatMap((file, index) => {
        const found = located[index]
        if (found === undefined) return [{ file, reason: 'the path leaves the workspace root' }]
        if (!limitedFiles.has(found.relative)) return [{ file: found.relative, reason: `only ${filesLimit} files are checked per call` }]
        const reason = reasons.get(found.relative)
        return reason === undefined ? [] : [{ file: found.relative, reason }]
      })
      return {
        diagnostics: diagnosis.diagnostics,
        checked: diagnosis.checked,
        unchecked,
        truncated: diagnosis.truncated,
      }
    }).pipe(
      Effect.catch(error =>
        Effect.succeed({
          diagnostics: [],
          checked: [],
          unchecked: input.paths.map(file => ({ file, reason: rootUnavailable(error) })),
          truncated: false,
        }),
      ),
    )
  }

  /** `code.symbols`: ask the configured symbols language server for a workspace symbol search. */
  static symbols(deps: CodeOperationDeps, input: { readonly query: string; readonly limit?: number | undefined; readonly timeoutMs?: number | undefined }) {
    return Effect.gen(function* () {
      const root = yield* WorkspacePaths.rootOf
      const language = deps.settings.symbolsLanguage ?? defaults.symbolsLanguage
      const limit = input.limit ?? defaults.symbolsLimit
      const found = yield* deps.pool.clientForLanguage({ root, language })
      if (found._tag === 'Unavailable') return { symbols: [], servers: [], truncated: false, note: found.reason }
      const outcome = yield* found.client.symbols({ query: input.query, timeoutMs: timeoutOf(deps, input.timeoutMs) }).pipe(
        Effect.map(symbols => ({ _tag: 'Symbols' as const, symbols })),
        Effect.catch(error => Effect.succeed({ _tag: 'Failed' as const, reason: `${error.message}. ${error.hint}` })),
      )

      if (outcome._tag === 'Failed') return { symbols: [], servers: [language], truncated: false, note: outcome.reason }
      const mapped = Diagnostics.toSymbols({ root, path: deps.path, symbols: outcome.symbols, limit })
      return { symbols: mapped.symbols, servers: [language], truncated: mapped.truncated, note: null }
    }).pipe(Effect.catch(error => Effect.succeed({ symbols: [], servers: [], truncated: false, note: rootUnavailable(error) })))
  }
}
