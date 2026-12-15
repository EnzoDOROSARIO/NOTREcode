import * as NodeRuntime from '@effect/platform-node/NodeRuntime'
import * as NodeServices from '@effect/platform-node/NodeServices'
import { PortablePlatform } from '@notrecode/host/portable-platform'
import { Console, Effect, FileSystem, Path, Schema, Stdio, Stream } from 'effect'
import { ChildProcess, ChildProcessSpawner } from 'effect/process'
import { LintRatchet } from '../lint-ratchet/ratchet.ts'

/**
 * `node --run lint:changed`: oxlint over only the files `jj diff --name-only` lists, judged on what the change adds.
 *
 * A cap in `tooling/lint-ratchet/caps.json` counts findings across the whole repository, so comparing a change's own
 * findings with that cap lets a new warning through whenever somebody else's slack, or the changed files' own small
 * count, sits below it. The tool therefore counts the same rule over the same paths at the parent revision too: a rule
 * may keep what `@-` already held there and may not grow, which is the ratchet's rule (warnings only go down) read on
 * one change. `node --run lint` keeps judging the whole tree and owns `--write`; nothing here ever raises a cap.
 *
 * The oxlint binary and the config come from this checkout (`tooling/lint-ratchet/../..`), while the files and the caps come
 * from the jj workspace the command runs in, so the tool lints any workspace with the rules it lives next to. A deleted file stays
 * in `jj diff --name-only`: it is skipped rather than handed to oxlint, which cannot read a path that is not there.
 *
 * `--base <rev>` reads a whole stack instead of `@` alone: the files changed from `<rev>` to `@`, judged against `<rev>`.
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

/** One warning rule a change added findings to: the count over the files it touched, and what those same paths held. */
interface AddedWarning {
  readonly rule: string
  readonly count: number
  readonly before: number
}

/**
 * The warning rules a change added findings to: the count over the files it touched, against the count over the same
 * paths at the parent revision. A rule may keep what it already held there — renaming a file or refactoring around a
 * known finding is not a new one — and may not grow by a single finding.
 */
export const addedWarnings = (input: {
  readonly now: Readonly<Record<string, number>>
  readonly before: Readonly<Record<string, number>>
}): ReadonlyArray<AddedWarning> =>
  Object.entries(input.now)
    .map(([rule, count]) => ({ rule, count, before: input.before[rule] ?? 0 }))
    .filter(row => row.count > row.before)
    .toSorted((left, right) => left.rule.localeCompare(right.rule))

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

  /** oxlint over one directory, the config always this checkout's, decoded into the ratchet's report. */
  const lint = (input: { readonly dir: string; readonly entries: ReadonlyArray<string>; readonly span: string }) =>
    capture({ command: oxlint, args: ['--config', path.join(checkout, '.oxlintrc.json'), '--format=json', ...input.entries], cwd: input.dir }).pipe(
      Effect.flatMap(run => Schema.decodeUnknownEffect(LintRatchet.reportFromJson)(run.stdout).pipe(Effect.mapError(() => noReport(run)))),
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

  // What those same paths held at the base (`@-` by default): the only baseline that separates a finding the change added from one it inherited.
  const parentRun = yield* capture({
    command: 'jj',
    args: ['--no-pager', '--color=never', '--ignore-working-copy', 'log', '-r', base, '--no-graph', '-T', 'commit_id'],
    cwd: root,
  }).pipe(Effect.withSpan('jj parent read'))
  const parent = parentRun.code === 0 ? parentRun.stdout.split('\n')[0]?.trim() : undefined
  if (parent === undefined || parent === '') return yield* insideWorkspace(parentRun)

  const inherited = yield* Effect.forEach(
    present,
    entry =>
      capture({ command: 'jj', args: ['--no-pager', '--color=never', '--ignore-working-copy', 'file', 'show', '-r', parent, '--', entry], cwd: root }).pipe(
        Effect.map(run => ({ entry, contents: run.code === 0 ? run.stdout : undefined })),
      ),
    // One `jj` per changed path: bounded, so a large change does not land hundreds of processes on one repository lock.
    { concurrency: 8 },
  )
  const before = yield* Effect.scoped(
    Effect.gen(function* () {
      const copies = inherited.filter(row => row.contents !== undefined)
      if (copies.length === 0) return {}
      // A file the parent revision did not have (or had empty) has nothing to type-check against; only findings count.
      const scratch = yield* fs.makeTempDirectoryScoped()
      yield* Effect.forEach(
        copies,
        row =>
          Effect.gen(function* () {
            const target = path.join(scratch, row.entry)
            yield* fs.makeDirectory(path.dirname(target), { recursive: true })
            yield* fs.writeFileString(target, row.contents ?? '')
          }),
        { concurrency: 'unbounded' },
      )
      const baseline = yield* lint({ dir: scratch, entries: copies.map(row => row.entry), span: 'oxlint parent run' })
      return LintRatchet.countsOf(baseline.diagnostics)
    }),
  )

  // The caps the linted workspace carries, so a change that lowers one is judged against its own tree; none means cap 0.
  const capsFile = path.join(root, 'tooling/lint-ratchet/caps.json')
  const caps = (yield* fs.exists(capsFile)) ? yield* Schema.decodeUnknownEffect(LintRatchet.capsFromJson)(yield* fs.readFileString(capsFile)) : {}
  const errors = report.diagnostics.filter(diagnostic => diagnostic.severity === 'error')
  const counts = LintRatchet.countsOf(report.diagnostics)
  const added = addedWarnings({ now: counts, before })

  for (const error of errors) yield* Console.error(`error ${error.code} ${error.filename}:${error.labels[0]?.span.line ?? 0} ${error.message}`)
  for (const row of added) {
    yield* Console.error(`new warning: ${row.rule} ${row.count} in the changed files (${row.before} at the parent, cap ${caps[row.rule] ?? 0})`)
    for (const line of LintRatchet.findingsOf({ diagnostics: report.diagnostics, rule: row.rule })) yield* Console.error(`  ${line}`)
  }
  if (errors.length > 0 || added.length > 0) {
    return yield* new LintChangedFailed({
      message: `${errors.length} lint error(s), ${added.length} warning rule(s) this change adds findings to.`,
      hint: `Fix the findings above (each names its file and line). Warnings only go down: a rule may keep what \`${base}\` already had in the files a change touches, never more, and a cap is never raised.`,
    })
  }
  const warnings = Object.values(counts).reduce((sum, count) => sum + count, 0)
  return yield* Console.log(`lint-changed: ${present.length} changed file(s), 0 errors, ${warnings} warning(s) and none of them new.`)
})

if (import.meta.main) program.pipe(Effect.provide(PortablePlatform.layer(NodeServices.layer)), NodeRuntime.runMain)
