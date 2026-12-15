/**
 * What a panel pays to read N thread workspaces: the same three reads per workspace, once with every read taking jj's
 * default working-copy snapshot, once with the first read recording the working copy and the two after it skipping it,
 * and once with no snapshot at all.
 *
 *   node verification/bench/jj-reads/run.ts [--workspaces 8] [--runs 5]
 *
 * The fixture is a scratch jj repository with `--workspaces` secondary jj workspaces beside it, each holding one file no
 * jj command has recorded (an editor just wrote it). Every sample dirties every workspace again, so every snapshotting
 * read has something to record: that is the state the owner measured on 2026-12-07 (the Workspaces panel took 5.9 s and
 * 0.44 s with `--ignore-working-copy`).
 *
 * Three series, each `--workspaces` × three reads:
 *
 * | series | what it runs |
 * | --- | --- |
 * | `snapshot-per-read` | `jj status`, the log and the diff per workspace, each taking its own snapshot (what `workspaces.status` did) |
 * | `snapshot-then-ignore` | the status records the working copy; the log and the diff read that record (what the plugin does now) |
 * | `ignore` | the three reads with `--ignore-working-copy` and no snapshot (a list of other workspaces' last state) |
 *
 * The count that matters is operations written: each one appends to the repository's operation log, under the repository
 * lock, and the count is read with `jj op log --ignore-working-copy` so the counter itself never snapshots.
 *
 * One JSON line per sample, then one summary line. A bench, not a test: it never asserts on time.
 */
import * as NodeServices from '@effect/platform-node/NodeServices'
import { Console, Effect, FileSystem, Path, Schema, Stdio, Stream } from 'effect'
import { ChildProcess, ChildProcessSpawner } from 'effect/process'

class BenchFailed extends Schema.TaggedError<BenchFailed>()('JjReadsBenchFailed', {
  message: Schema.String,
  hint: Schema.String,
}) {}

/** JJ has no identity on a fresh machine: the fixture's child processes get one explicitly. */
const environment = { JJ_USER: 'Notrecode Bench', JJ_EMAIL: 'bench@notrecode.local', JJ_CONFIG: '/dev/null' }

const medians = (values: ReadonlyArray<number>): number => {
  const sorted = [...values].sort((left, right) => left - right)
  const middle = Math.floor(sorted.length / 2)
  return sorted.length % 2 === 0 ? ((sorted[middle - 1] ?? 0) + (sorted[middle] ?? 0)) / 2 : (sorted[middle] ?? 0)
}

/** One `jj` call, its exit code and both streams. */
const jj = (args: ReadonlyArray<string>, cwd: string) =>
  Effect.scoped(
    Effect.gen(function* () {
      const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
      const child = yield* spawner.spawn(
        ChildProcess.make('jj', ['--no-pager', '--color=never', ...args], { cwd, env: environment, extendEnv: true, stdin: 'ignore' }),
      )
      const [stdout, stderr, exitCode] = yield* Effect.all(
        [Stream.mkString(Stream.decodeText(child.stdout)), Stream.mkString(Stream.decodeText(child.stderr)), child.exitCode],
        { concurrency: 'unbounded' },
      )
      if (Number(exitCode) !== 0)
        return yield* new BenchFailed({ message: `jj ${args.join(' ')} exited ${exitCode}: ${stderr.trim()}`, hint: `Run it in ${cwd}.` })

      return stdout
    }),
  )

/** Every operation in the repository's log: read without a snapshot, so the counter writes nothing. */
const operationCount = (root: string) =>
  Effect.map(
    jj(['--ignore-working-copy', 'op', 'log', '--no-graph', '-T', 'id ++ "\\n"'], root),
    output => output.split('\n').filter(line => line.trim() !== '').length,
  )

/** The three reads `workspaces.status` makes for one repository, in the order it makes them. */
const reads = (workspace: string, ignoreWorkingCopy: boolean) => {
  const flag = ignoreWorkingCopy ? ['--ignore-working-copy'] : []
  return [
    jj([...flag, 'status'], workspace),
    jj([...flag, 'log', '--no-graph', '-r', '(@-)..@', '-T', 'change_id ++ "\\n"'], workspace),
    jj([...flag, 'diff', '--summary', '--from', '@-', '--to', '@'], workspace),
  ]
}

/** The first read records the working copy; the reads after it read that record, so none of them walks it again. */
const readsAfterSnapshot = (workspace: string) => {
  const [first] = reads(workspace, false)
  return first === undefined ? [] : [first, ...reads(workspace, true).slice(1)]
}

const series = {
  'snapshot-per-read': (workspaces: ReadonlyArray<string>) =>
    Effect.forEach(workspaces, workspace => Effect.forEach(reads(workspace, false), effect => Effect.asVoid(effect), { concurrency: 1 }), { concurrency: 1 }),
  'snapshot-then-ignore': (workspaces: ReadonlyArray<string>) =>
    Effect.forEach(workspaces, workspace => Effect.forEach(readsAfterSnapshot(workspace), effect => Effect.asVoid(effect), { concurrency: 1 }), {
      concurrency: 1,
    }),
  ignore: (workspaces: ReadonlyArray<string>) =>
    Effect.forEach(workspaces, workspace => Effect.forEach(reads(workspace, true), effect => Effect.asVoid(effect), { concurrency: 1 }), { concurrency: 1 }),
} as const

type SeriesName = keyof typeof series

/** The order the report reads in: the two snapshotting answers, then the read that takes none. */
const seriesNames: ReadonlyArray<SeriesName> = ['snapshot-per-read', 'snapshot-then-ignore', 'ignore']

const argument = (args: ReadonlyArray<string>, name: string, fallback: number): number => {
  const index = args.indexOf(`--${name}`)
  const value = index >= 0 ? args[index + 1] : undefined
  return value === undefined ? fallback : Number(value)
}

const program = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const args = (yield* (yield* Stdio.Stdio).args).filter(argument => argument !== '--')
  if (args.includes('--help')) {
    return yield* Console.log('usage: node verification/bench/jj-reads/run.ts [--workspaces 8] [--runs 5]')
  }
  const count = argument(args, 'workspaces', 8)
  const runs = argument(args, 'runs', 5)
  const holder = yield* fs.makeTempDirectoryScoped({ prefix: 'notrecode-jj-reads-' })
  const root = path.join(holder, 'repo')
  yield* fs.makeDirectory(root, { recursive: true })
  yield* jj(['git', 'init'], root)
  yield* fs.writeFileString(path.join(root, 'README.md'), 'base\n')
  yield* jj(['describe', '-m', 'base'], root)
  yield* jj(['bookmark', 'create', 'main', '-r', '@'], root)
  const workspaces: Array<string> = []
  for (let index = 0; index < count; index += 1) {
    const workspace = path.join(holder, `thread-${String(index)}`)
    yield* jj(['workspace', 'add', '--name', `thread-${String(index)}`, '-r', 'main', workspace], root)
    workspaces.push(workspace)
  }
  yield* Console.log(`fixture: ${String(count)} workspaces under ${holder}, ${String(runs)} runs per series`)

  const summaries: Array<{ readonly series: SeriesName; readonly ms: number; readonly operations: number }> = []
  // One counter across every series and sample: a file that repeats an earlier sample's content is already recorded, and
  // the snapshotting read would have nothing to write.
  let sample = 0
  for (const name of seriesNames) {
    const samples: Array<{ readonly ms: number; readonly operations: number }> = []
    for (let run = 0; run < runs; run += 1) {
      sample += 1
      for (const workspace of workspaces) yield* fs.writeFileString(path.join(workspace, 'draft.txt'), `sample ${String(sample)}\n`)
      const before = yield* operationCount(root)
      const started = yield* Effect.sync(() => performance.now())
      yield* series[name](workspaces)
      const ms = (yield* Effect.sync(() => performance.now())) - started
      const operations = (yield* operationCount(root)) - before
      samples.push({ ms, operations })
      yield* Console.log(JSON.stringify({ series: name, run, ms: Math.round(ms), operations }))
    }
    const summary = { series: name, ms: Math.round(medians(samples.map(sample => sample.ms))), operations: samples[0]?.operations ?? 0 }
    summaries.push(summary)
    yield* Console.log(JSON.stringify({ summary }))
  }
  const before = summaries.find(summary => summary.series === 'snapshot-per-read')
  const after = summaries.find(summary => summary.series === 'snapshot-then-ignore')
  if (before !== undefined && after !== undefined) {
    yield* Console.log(
      `snapshot-then-ignore against snapshot-per-read: ${String(before.operations)} → ${String(after.operations)} operations, ${String(before.ms)} ms → ${String(after.ms)} ms`,
    )
  }
}).pipe(Effect.provide(NodeServices.layer), Effect.scoped)

Effect.runPromise(program).catch(error => {
  console.error(error)
  process.exitCode = 1
})
