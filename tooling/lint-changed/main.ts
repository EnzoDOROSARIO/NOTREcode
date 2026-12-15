import * as NodeRuntime from '@effect/platform-node/NodeRuntime'
import * as NodeServices from '@effect/platform-node/NodeServices'
import { PortablePlatform } from '@notrecode/host/portable-platform'
import { Console, Effect, FileSystem, Path, Schema, Stdio, Stream } from 'effect'
import { ChildProcess, ChildProcessSpawner } from 'effect/process'
import { OxlintReport } from '../oxlint-report/report.ts'

/**
 * `node --run lint:changed`: oxlint over only the files `jj diff --name-only` lists. Every rule is `error` or `off`
 * (`tooling/antislop/test/rule-severity.test.ts`), so any finding in a changed file fails, with its file and line.
 *
 * The oxlint binary and the config come from this checkout, while the files come from the jj workspace the command runs
 * in, so the tool lints any workspace with the rules it lives next to. A deleted file stays in `jj diff --name-only`: it
 * is skipped rather than handed to oxlint, which cannot read a path that is not there.
 *
 * `--base <rev>` reads a whole stack instead of `@` alone: the files changed from `<rev>` to `@`.
 * `node --run check` passes the stack's fork point with main, so an empty `@` on top of finished work still lints that work.
 */

/** `--base <rev>` or `--base=<rev>`; `@-` (the working-copy change alone) when absent. */
const baseOf = (args: ReadonlyArray<string>): string => {
  const index = args.indexOf('--base')
  const inline = args.find(arg => arg.startsWith('--base='))
  if (inline !== undefined) return inline.slice('--base='.length)
  return (index === -1 ? undefined : args[index + 1]) ?? '@-'
}

/** The extensions oxlint parses. Anything else in the diff (Markdown, JSON, images) has no finding to count. */
const lintableExtensions: ReadonlySet<string> = new Set(['.ts', '.tsx', '.mts', '.cts', '.js', '.jsx', '.mjs', '.cjs'])

const extensionOf = (entry: string): string => {
  const dot = entry.lastIndexOf('.')
  return dot > entry.lastIndexOf('/') ? entry.slice(dot).toLowerCase() : ''
}

/** The changed paths oxlint can read, in the order `jj` printed them. */
export const selectLintable = (paths: ReadonlyArray<string>): ReadonlyArray<string> => paths.filter(entry => lintableExtensions.has(extensionOf(entry)))

/** A tool this program needs said no: its own output is above, so only the way forward is left to say. */
class LintChangedFailed extends Schema.TaggedError<LintChangedFailed>()('LintChangedFailed', { message: Schema.String, hint: Schema.String }) {}

interface Captured {
  readonly code: number
  readonly stdout: string
  readonly stderr: string
}

/** One process, captured whole. No `cwd` inherits the caller's, which is what `jj` needs to find the workspace. */
const capture = (input: { readonly command: string; readonly args: ReadonlyArray<string>; readonly cwd?: string | undefined }) =>
  Effect.scoped(
    Effect.gen(function* () {
      const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
      const handle = yield* spawner.spawn(ChildProcess.make(input.command, [...input.args], { cwd: input.cwd }))
      const [code, stdout, stderr] = yield* Effect.all(
        [handle.exitCode, Stream.mkString(Stream.decodeText(handle.stdout)), Stream.mkString(Stream.decodeText(handle.stderr))],
        { concurrency: 'unbounded' },
      )

      return { code: Number(code), stdout, stderr } satisfies Captured
    }),
  )

const program = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const checkout = path.resolve(import.meta.dirname, '..', '..')
  const oxlint = path.join(checkout, 'node_modules/.bin/oxlint')

  const insideWorkspace = (error: Captured) =>
    new LintChangedFailed({
      message: `\`jj root\` did not name a jj workspace: ${error.stderr.trim() === '' ? `exit ${error.code}` : error.stderr.trim()}`,
      hint: 'Run it inside a jj workspace (`jj git init` there), or `node --run lint` for the whole tree from this checkout.',
    })

  const noReport = (error: Captured) =>
    new LintChangedFailed({
      message: `oxlint did not print a JSON report: ${error.stderr.trim() === '' ? `exit ${error.code}` : error.stderr.trim()}`,
      hint: 'Running `node --run lint` from this checkout shows oxlint’s own error (a broken .oxlintrc.json or JS plugin).',
    })

  /** oxlint over one directory, the config always this checkout's, decoded into its report. */
  const lint = (input: { readonly dir: string; readonly entries: ReadonlyArray<string>; readonly span: string }) =>
    capture({ command: oxlint, args: ['--config', path.join(checkout, '.oxlintrc.json'), '--format=json', ...input.entries], cwd: input.dir }).pipe(
      Effect.flatMap(run => Schema.decodeUnknownEffect(OxlintReport.fromJson)(run.stdout).pipe(Effect.mapError(() => noReport(run)))),
      Effect.withSpan(input.span),
    )

  const rootRun = yield* capture({ command: 'jj', args: ['--no-pager', '--color=never', 'root'] }).pipe(Effect.withSpan('jj root read'))
  if (rootRun.code !== 0) return yield* insideWorkspace(rootRun)
  const root = rootRun.stdout.trim()

  const base = baseOf(yield* (yield* Stdio.Stdio).args)
  const range = base === '@-' ? [] : ['--from', base, '--to', '@']
  const diffRun = yield* capture({ command: 'jj', args: ['--no-pager', '--color=never', 'diff', '--name-only', ...range], cwd: root }).pipe(
    Effect.withSpan('jj changed list'),
  )
  if (diffRun.code !== 0) return yield* insideWorkspace(diffRun)
  const changed = diffRun.stdout
    .split('\n')
    .map(line => line.trim())
    .filter(line => line !== '')

  const present = yield* Effect.forEach(
    selectLintable(changed).filter(entry => !entry.startsWith('/')),
    entry => fs.exists(path.join(root, entry)).pipe(Effect.map(exists => ({ entry, exists }))),
    { concurrency: 'unbounded' },
  ).pipe(Effect.map(rows => rows.filter(row => row.exists).map(row => row.entry)))
  if (present.length === 0) {
    return yield* Console.log(`lint-changed: no changed files to lint (${changed.length} path(s) in \`jj diff --name-only\`, none a file oxlint reads).`)
  }

  const report = yield* lint({ dir: root, entries: present, span: 'oxlint changed run' })

  const errors = report.diagnostics

  for (const error of errors) yield* Console.error(`error ${error.code} ${error.filename}:${error.labels[0]?.span.line ?? 0} ${error.message}`)
  if (errors.length > 0) {
    return yield* new LintChangedFailed({
      message: `${errors.length} lint finding(s) in the changed files.`,
      hint: 'Fix the findings above (each names its file and line); a rule that does not fit the code is turned off in .oxlintrc.json with its reason, never relaxed to a warning.',
    })
  }
  return yield* Console.log(`lint-changed: ${present.length} changed file(s), 0 findings.`)
})

if (import.meta.main) program.pipe(Effect.provide(PortablePlatform.layer(NodeServices.layer)), NodeRuntime.runMain)
