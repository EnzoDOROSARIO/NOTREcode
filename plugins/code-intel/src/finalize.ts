import { contribute, type Contribution } from '@notrecode/kernel/contribution'
import { type InvokeError } from '@notrecode/kernel/errors'
import { invoke, type Kernel } from '@notrecode/kernel/kernel-service'
import { type Diagnostic, fsApplyPatch, fsEdit, fsRead, fsWrite } from '@notrecode/tools-core/contracts'
import { ChildProcessSpawner } from 'effect/process'
import { Effect, FileSystem, Path } from 'effect'
import { defaults, type CodeIntelSettings } from './contracts.ts'
import { Diagnostics } from './diagnostics.ts'
import { Formatting, type FormatOutcome, type ResolvedFormatter } from './format.ts'
import type { ServerPool } from './lsp/servers.ts'
import { WorkspacePaths } from './workspace.ts'

export interface FinalizeDeps {
  readonly fs: FileSystem.FileSystem
  readonly path: Path.Path
  readonly spawner: ChildProcessSpawner.ChildProcessSpawner['Service']
  readonly settings: CodeIntelSettings
  readonly pool: ServerPool
  readonly formatters: ReadonlyArray<ResolvedFormatter>
  readonly detect: boolean
  /** False loads no finalizer: the two operations still answer when called directly. */
  readonly mutations: boolean
}

type Extras = {
  readonly formatted?: boolean
  readonly formatError?: string
  readonly diagnostics?: ReadonlyArray<Diagnostic>
}
interface MutableFormatExtras {
  formatted?: boolean
  formatError?: string
}

const formatExtras = (outcome: FormatOutcome): Extras => {
  const extras: MutableFormatExtras = {}
  if (outcome.formatted) extras.formatted = true
  if (outcome.error !== undefined) extras.formatError = outcome.error
  return extras
}

const formatTimeoutMs = (deps: FinalizeDeps) => deps.settings.formatting?.timeoutMs ?? defaults.formatTimeoutMs

/**
 * A formatter rewrites the file after tools-core took its receipt, so the next edit would look like someone else's
 * change. One `fs.read` in the same thread records the formatted state. A missing or unreadable file keeps the write
 * result: the formatter already reported its own failure.
 */
const refreshReceipts = (deps: FinalizeDeps, files: ReadonlyArray<string>): Effect.Effect<void, InvokeError, Kernel> =>
  Effect.forEach(files, file => Effect.ignore(invoke(fsRead, { path: file, limit: 1 })), { discard: true }).pipe(
    Effect.asVoid,
    Effect.catchCause(cause => Effect.logDebug('could not refresh the read receipt after formatting', { cause: String(cause) })),
  )

const formatTargets = (deps: FinalizeDeps, files: ReadonlyArray<string>): Effect.Effect<Extras, InvokeError, Kernel> =>
  Effect.gen(function* () {
    if (deps.settings.formatting?.enabled === false) return {}
    const root = yield* WorkspacePaths.rootOf
    const located = files.flatMap(file => {
      const found = WorkspacePaths.locate({ root, path: deps.path, file })
      return found === undefined ? [] : [found.absolute]
    })
    if (located.length === 0) return {}
    const outcome = yield* Formatting.files({
      fs: deps.fs,
      path: deps.path,
      spawner: deps.spawner,
      root,
      files: located,
      configured: deps.formatters,
      detect: deps.detect,
      timeoutMs: formatTimeoutMs(deps),
    })
    if (outcome.formatted) yield* refreshReceipts(deps, files)

    return formatExtras(outcome)
  })

const diagnosticsTargets = (deps: FinalizeDeps, files: ReadonlyArray<string>): Effect.Effect<Extras, InvokeError, Kernel> =>
  Effect.gen(function* () {
    if (deps.settings.diagnostics?.enabled === false) return {}
    const root = yield* WorkspacePaths.rootOf
    const located = files.flatMap(file => {
      const found = WorkspacePaths.locate({ root, path: deps.path, file })
      return found === undefined ? [] : [found]
    })
    const maxFiles = deps.settings.diagnostics?.maxFiles ?? defaults.diagnosticsMaxFiles
    const limited = located.slice(0, maxFiles)
    if (limited.length === 0) return {}
    const diagnosis = yield* Diagnostics.diagnoseFiles({
      pool: deps.pool,
      fs: deps.fs,
      path: deps.path,
      root,
      files: limited,
      timeoutMs: deps.settings.diagnostics?.timeoutMs ?? defaults.diagnosticsTimeoutMs,
      limit: deps.settings.diagnostics?.limit ?? defaults.diagnosticsLimit,
    })

    // Nothing answered: omit the field so "no diagnostics" never reads as "clean".
    if (diagnosis.checked.length === 0) return {}
    return { diagnostics: diagnosis.diagnostics }
  })

/**
 * Format-on-write and diagnostics as `finalize` contributions: the tool impl is untouched, the caller sees the same
 * operation, and a failure here never fails the edit. Formatting runs in the innermost band so diagnostics read the
 * formatted file (finalizers apply from the innermost band outwards).
 */
export const codeIntelFinalizers = (deps: FinalizeDeps): ReadonlyArray<Contribution> => {
  const writeFormat = contribute(fsWrite).finalize({
    name: 'format-written-file',
    band: 'innermost',
    map: (output, _input) =>
      formatTargets(deps, [output.path]).pipe(
        Effect.map(extras => ({ ...output, ...extras })),
        Effect.catchCause(cause =>
          Effect.logDebug('format-on-write failed; the write result is unchanged', { path: output.path, cause: String(cause) }).pipe(Effect.as(output)),
        ),
      ),
  })

  const editFormat = contribute(fsEdit).finalize({
    name: 'format-edited-file',
    band: 'innermost',
    map: (output, _input) =>
      formatTargets(deps, [output.path]).pipe(
        Effect.map(extras => ({ ...output, ...extras })),
        Effect.catchCause(cause =>
          Effect.logDebug('format-on-write failed; the edit result is unchanged', { path: output.path, cause: String(cause) }).pipe(Effect.as(output)),
        ),
      ),
  })

  const patchFormat = contribute(fsApplyPatch).finalize({
    name: 'format-patched-files',
    band: 'innermost',
    map: (output, _input) =>
      formatTargets(
        deps,
        output.changes.flatMap(change => (change.action === 'delete' ? [] : [change.movedTo ?? change.path])),
      ).pipe(
        Effect.map(extras => ({ ...output, ...extras })),
        Effect.catchCause(cause => Effect.logDebug('format-on-write failed; the patch result is unchanged', { cause: String(cause) }).pipe(Effect.as(output))),
      ),
  })

  const writeDiagnostics = contribute(fsWrite).finalize({
    name: 'diagnose-written-file',
    band: 'default',
    map: (output, _input) =>
      diagnosticsTargets(deps, [output.path]).pipe(
        Effect.map(extras => ({ ...output, ...extras })),
        Effect.catchCause(cause =>
          Effect.logDebug('diagnostics after write failed; the write result is unchanged', { path: output.path, cause: String(cause) }).pipe(Effect.as(output)),
        ),
      ),
  })

  const editDiagnostics = contribute(fsEdit).finalize({
    name: 'diagnose-edited-file',
    band: 'default',
    map: (output, _input) =>
      diagnosticsTargets(deps, [output.path]).pipe(
        Effect.map(extras => ({ ...output, ...extras })),
        Effect.catchCause(cause =>
          Effect.logDebug('diagnostics after edit failed; the edit result is unchanged', { path: output.path, cause: String(cause) }).pipe(Effect.as(output)),
        ),
      ),
  })

  const patchDiagnostics = contribute(fsApplyPatch).finalize({
    name: 'diagnose-patched-files',
    band: 'default',
    map: (output, _input) =>
      diagnosticsTargets(
        deps,
        output.changes.flatMap(change => (change.action === 'delete' ? [] : [change.movedTo ?? change.path])),
      ).pipe(
        Effect.map(extras => ({ ...output, ...extras })),
        Effect.catchCause(cause =>
          Effect.logDebug('diagnostics after patch failed; the patch result is unchanged', { cause: String(cause) }).pipe(Effect.as(output)),
        ),
      ),
  })

  return [writeFormat, editFormat, patchFormat, writeDiagnostics, editDiagnostics, patchDiagnostics]
}
