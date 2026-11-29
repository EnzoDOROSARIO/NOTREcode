import * as NodeRuntime from '@effect/platform-node/NodeRuntime'
import * as NodeServices from '@effect/platform-node/NodeServices'
import { Console, Effect, FileSystem, Path, Schema, Stream } from 'effect'
import { ChildProcess, ChildProcessSpawner } from 'effect/process'
import { LintRatchet } from '../lint-ratchet/ratchet.ts'

/**
 * `node tooling/lint-changed/main.ts`: oxlint and the warning ratchet of `node --run lint`, over only the files
 * `jj diff --name-only` lists. A change is judged on what it touched: a warning rule is compared against its cap for the
 * findings this change holds, so a file that is clean now passes even while the repository-wide count still sits at its
 * cap, and someone else's slack never decides the verdict. Caps are never raised here (`node --run lint` owns `--write`).
 *
 * The oxlint binary and the config come from this checkout (`tooling/lint-ratchet/../..`), while the files come from the
 * jj workspace the command runs in, so the tool lints any workspace with the rules it lives next to. A deleted file stays
 * in `jj diff --name-only`: it is skipped rather than handed to oxlint, which cannot read a path that is not there.
 */

/** The extensions oxlint parses. Anything else in the diff (Markdown, JSON, images) has no finding to count. */
const lintableExtensions: ReadonlySet<string> = new Set(['.ts', '.tsx', '.mts', '.cts', '.js', '.jsx', '.mjs', '.cjs'])

const extensionOf = (entry: string): string => {
  const dot = entry.lastIndexOf('.')
  return dot > entry.lastIndexOf('/') ? entry.slice(dot).toLowerCase() : ''
}

/** The changed paths oxlint can read, in the order `jj` printed them. */
export const selectLintable = (paths: ReadonlyArray<string>): ReadonlyArray<string> => paths.filter(entry => lintableExtensions.has(extensionOf(entry)))

/**
 * The caps that apply to this change: only the rules its own findings mention. A rule the change never triggers is not
 * judged, so the tool reports neither another file's slack nor a cap nobody here is near.
 */
export const capsOfChanged = (input: { readonly counts: Readonly<Record<string, number>>; readonly caps: Readonly<Record<string, number>> }) =>
  Object.fromEntries(Object.entries(input.caps).filter(([rule]) => rule in input.counts))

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

  const insideWorkspace = (error: Captured) =>
    new LintChangedFailed({
      message: `\`jj root\` did not name a jj workspace: ${error.stderr.trim() === '' ? `exit ${error.code}` : error.stderr.trim()}`,
      hint: 'Run it inside a jj workspace (`jj git init` there), or `node --run lint` for the whole tree from this checkout.',
    })

  const rootRun = yield* capture({ command: 'jj', args: ['root'] }).pipe(Effect.withSpan('jj root read'))
  if (rootRun.code !== 0) return yield* insideWorkspace(rootRun)
  const root = rootRun.stdout.trim()

  const diffRun = yield* capture({ command: 'jj', args: ['diff', '--name-only'], cwd: root }).pipe(Effect.withSpan('jj changed list'))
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

  const oxlintRun = yield* capture({
    command: path.join(checkout, 'node_modules/.bin/oxlint'),
    args: ['--config', path.join(checkout, '.oxlintrc.json'), '--format=json', ...present],
    cwd: root,
  }).pipe(Effect.withSpan('oxlint changed run'))
  const report = yield* Schema.decodeUnknownEffect(LintRatchet.reportFromJson)(oxlintRun.stdout).pipe(
    Effect.mapError(
      () =>
        new LintChangedFailed({
          message: `oxlint did not print a JSON report: ${oxlintRun.stderr.trim() === '' ? `exit ${oxlintRun.code}` : oxlintRun.stderr.trim()}`,
          hint: 'Running `node --run lint` from this checkout shows oxlint’s own error (a broken .oxlintrc.json or JS plugin).',
        }),
    ),
  )
  const caps = yield* Schema.decodeUnknownEffect(LintRatchet.capsFromJson)(yield* fs.readFileString(path.join(checkout, 'tooling/lint-ratchet/caps.json')))
  const verdict = LintRatchet.judge({ diagnostics: report.diagnostics, caps: capsOfChanged({ counts: LintRatchet.countsOf(report.diagnostics), caps }) })

  for (const error of verdict.errors) yield* Console.error(`error ${error.code} ${error.filename}:${error.labels[0]?.span.line ?? 0} ${error.message}`)
  for (const overrun of verdict.overruns) {
    yield* Console.error(`over cap: ${overrun.rule} ${overrun.count} > ${overrun.cap}`)
    for (const line of LintRatchet.findingsOf({ diagnostics: report.diagnostics, rule: overrun.rule })) yield* Console.error(`  ${line}`)
  }
  if (verdict.errors.length > 0 || verdict.overruns.length > 0) {
    return yield* new LintChangedFailed({
      message: `${verdict.errors.length} lint error(s), ${verdict.overruns.length} warning rule(s) above their cap in the changed files.`,
      hint: 'Fix the findings above (each names its file and line). A cap is never raised: `node --run lint` judges the whole tree and, once the findings are gone, lowers the caps it can.',
    })
  }
  const warnings = Object.values(verdict.counts).reduce((sum, count) => sum + count, 0)
  return yield* Console.log(`lint-changed: ${present.length} changed file(s), 0 errors, ${warnings} warning(s) within caps.`)
})

if (import.meta.main) program.pipe(Effect.provide(NodeServices.layer), NodeRuntime.runMain)
