/**
 * Replays landed changes and the ten planted bugs through the shipped selector (`answer` in
 * plugins/project-checks/src/test-select.ts), against one full Vitest record, and prints what each would run.
 *
 *   node verification/bench/test-select/replay.ts --map <dependencies.json> --log <full unit run log> --day 2026-12-06 [--out <json>]
 *   node verification/bench/test-select/replay.ts --map <dependencies.json> --durations <results.json> --landings <land-queue.log>
 *     [--reads <reads.json | reads folder>] [--out <json>]
 *
 * `--landings` replays every landing the queue pushed: each distinct commit a `VERDICT … PUSHED` line names is one landing,
 * its change the diff from the previous one (a commit this clone does not hold is skipped). `--reads` adds main-check's traced reads (`tooling/vitest/trace-reads.ts`);
 * without it the selector answers as it did before traces. `--durations` is Vitest's results.json of the full run: a
 * selection is modelled on the lander alone when that takes under 60 s, else sharded like the full run (`throughput`);
 * a whole-project answer costs the measured sharded run, 215 s.
 *
 * Landings: main's first-parent commits committed on `--day`, grouped into one landing when a commit follows the previous
 * one within two minutes (the lander rebases a batch in seconds; two landings are minutes apart). Each landing's change
 * is `jj diff --summary` over its commits. Bugs: the ten commits of results.json, each its own change against its parent,
 * scored against results.json's single-file-verified ground truth: `Full`, or a selection holding a ground-truth file, is
 * a catch; a selection holding none is false-safe.
 *
 * Approximations, said where they matter: every change is answered against one record (main-check's full run, not each
 * commit's parent), and a reader's source is read from this checkout. The gate estimate is the selected files' times in
 * the full run's log, summed and spread over the lander's 4 workers, plus 10 s of Vitest start, beside 35 s of static
 * gates running in parallel; a refused change is the full project on builder-linux, 263-443 s in today's verdicts.
 */
import * as NodeServices from '@effect/platform-node/NodeServices'
import { Duration, Effect, FileSystem, Option, Schema, Stream } from 'effect'
import { ChildProcess, ChildProcessSpawner } from 'effect/process'
import { type Selection, TestSelectCore } from '../../../plugins/project-checks/src/test-select.ts'

const root = new URL('../../../', import.meta.url).pathname.replace(/\/$/u, '')
const flag = (name: string) => {
  const index = process.argv.indexOf(`--${name}`)
  return index === -1 ? undefined : process.argv[index + 1]
}
const staticGates = 35
const vitestStart = 10
const budget = 180

const run = (args: ReadonlyArray<string>) =>
  Effect.scoped(
    Effect.gen(function* () {
      const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
      const handle = yield* spawner.spawn(ChildProcess.make('jj', ['--ignore-working-copy', ...args], { cwd: root }))
      const [code, stdout] = yield* Effect.all([handle.exitCode, Stream.mkString(Stream.decodeText(handle.stdout))], { concurrency: 'unbounded' }).pipe(
        Effect.timeout(Duration.seconds(60)),
      )

      return Number(code) === 0 ? Option.some(stdout) : Option.none()
    }),
  ).pipe(Effect.orElseSucceed(() => Option.none<string>()))

const Bugs = Schema.Struct({
  commits: Schema.Array(Schema.Struct({ key: Schema.String, commit: Schema.String, ground_truth: Schema.Array(Schema.String) })),
})

const ansi = new RegExp(`${String.fromCharCode(27)}\\[[0-9;]*m`, 'gu')

/** Per-file wall times from a full run's log: `✓  unit  <file> (N tests) 123ms`. */
const fileTimes = (log: string) => {
  const times = new Map<string, number>()
  for (const line of log.replace(ansi, '').split('\n')) {
    const match = /^\s*[✓×❯↓]\s+(?:\|?unit\|?\s+)?(\S+\.test\.ts) \((\d+) tests?[^)]*\)(?: (\d+)ms)?/u.exec(line)
    if (match?.[1] !== undefined) times.set(match[1], Number(match[3] ?? 0))
  }
  return times
}

const Durations = Schema.Struct({
  projects: Schema.Struct({ unit: Schema.Struct({ files: Schema.Record(Schema.String, Schema.Struct({ duration: Schema.Number })) }) }),
})

/** Per-file wall times from Vitest's results.json. */
const durationTimes = (text: string) =>
  new Map(Object.entries(Schema.decodeUnknownSync(Schema.fromJsonString(Durations))(text).projects.unit.files).map(([file, entry]) => [file, entry.duration]))

/** The traces a `--reads` path holds: a merged reads.json, or a folder of per-file traces. */
const readTraces = (path: string | undefined) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    if (path === undefined) return Option.none()
    const info = yield* fs.stat(path)
    if (info.type === 'File') return TestSelectCore.foldTraces({ merged: Option.some(yield* fs.readFileString(path)), files: [] })
    const entries = yield* fs.readDirectory(path)
    const texts = yield* Effect.forEach(entries, entry => fs.readFileString(`${path}/${entry}`), { concurrency: 32 })

    return TestSelectCore.foldTraces({ merged: Option.none(), files: texts })
  })

/** The pushed commits of a land-queue.log, in order, one per landing (a batch's lines share one). */
const pushedLandings = (log: string) => {
  const shas: Array<string> = []
  for (const match of log.matchAll(/^VERDICT \S+ PUSHED (?:\(git batch of \d+\) |\(batch\) \S+ |\S+ )?([0-9a-f]{7,40})\b/gmu)) {
    const sha = match[1] ?? ''
    if (!shas.includes(sha)) shas.push(sha)
  }
  return shas
}

/**
 * Throughput in results.json seconds (the reference host, builder-linux, speed 1) per wall second, measured on 2026-12-07's
 * gates: the whole project (4 745 s of recorded work) ran sharded in 215 s with 30 s of shipping and install, 25.6 per
 * second; the lander alone (4 workers at speed 4.8) reaches about two thirds of its 19.2, 12.7 per second.
 */
const throughput = { lander: 12.7, sharded: 25.6, overhead: 30, full: 215 }

const program = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem
  const map = flag('map')
  const logFile = flag('log')
  const day = flag('day')
  const landingsLog = flag('landings')
  const durations = flag('durations')
  if (map === undefined || (landingsLog === undefined && (logFile === undefined || day === undefined)))
    return yield* Effect.die(
      'usage: replay.ts --map <dependencies.json> (--log <unit log> --day YYYY-MM-DD | --durations <results.json> --landings <land-queue.log>)',
    )
  const records = yield* TestSelectCore.foldRecords({ cwd: root, texts: [yield* fs.readFileString(map)] })
  if (Option.isNone(records)) return yield* Effect.die(`${map} holds no complete unit record`)
  const traces = yield* readTraces(flag('reads'))
  const times = durations === undefined ? fileTimes(yield* fs.readFileString(logFile ?? '')) : durationTimes(yield* fs.readFileString(durations))
  const median = [...times.values()].toSorted((left, right) => left - right)[Math.floor(times.size / 2)] ?? 0
  const known = [...records.value.files.keys()]

  // Every landing reads the same sources: read each once.
  const texts = new Map<string, string>()
  const read = (file: string) =>
    texts.has(file)
      ? Effect.succeed(texts.get(file) ?? '')
      : Effect.map(fs.readFileString(file).pipe(Effect.orElseSucceed(() => '')), text => {
          texts.set(file, text)
          return text
        })

  const ask = (input: { readonly from: string; readonly to: string }) =>
    Effect.gen(function* () {
      const summary = yield* run(['diff', '--summary', '--from', input.from, '--to', input.to])
      const changes = TestSelectCore.parseJj(Option.getOrElse(summary, () => ''))
      const show = (revision: string) => (file: string) => run(['file', 'show', '-r', revision, file])
      const added = changes.filter(change => change.status === 'A' && change.path.endsWith('.test.ts') && !change.path.endsWith('.system.test.ts'))
      const selection: Selection = yield* TestSelectCore.answer({
        root,
        changes,
        records,
        traces,
        universe: Effect.succeed([...new Set([...known, ...added.map(change => change.path)])]),
        text: read,
        before: show(input.from),
        after: show(input.to),
      })

      const work = selection._tag === 'Full' ? undefined : selection.files.reduce((sum, file) => sum + (times.get(file) ?? median), 0) / 1000
      const local = work === undefined ? undefined : vitestStart + work / throughput.lander
      // The lander shards a selection over 60 s of its own time (tooling/land-shard), like the whole project.
      const tests =
        work === undefined || local === undefined
          ? throughput.full
          : work / throughput.lander <= 60
            ? local
            : Math.min(local, throughput.overhead + work / throughput.sharded)
      const seconds = work === undefined ? undefined : Math.round(local ?? 0)
      const gate = seconds === undefined ? undefined : Math.max(staticGates, seconds + 3)
      return {
        changes: changes.length,
        paths: changes.map(change => `${change.status} ${change.path}`),
        selection,
        gate,
        tests: Math.round(tests),
        files: selection._tag === 'Full' ? undefined : selection.files.length,
      }
    })

  const bugs = Schema.decodeUnknownSync(Schema.fromJsonString(Bugs))(
    (yield* fs.readFileString(`${root}/verification/bench/test-select/results.json`)).replace(/\bNaN\b/gu, 'null'),
  )
  const scored = yield* Effect.forEach(bugs.commits, bug =>
    Effect.map(ask({ from: `${bug.commit}-`, to: bug.commit }), result => {
      const truth = bug.ground_truth.filter(file => known.includes(file))
      const caught = result.selection._tag === 'Full' || result.selection.files.some(file => bug.ground_truth.includes(file))
      return {
        key: bug.key,
        answer: result.selection._tag === 'Full' ? `Full ${result.selection.reason}` : `${result.selection.files.length} files`,
        truth: bug.ground_truth.length,
        truthToday: truth.length,
        // A ground-truth file main no longer has cannot be selected by any answer against today's record.
        verdict: bug.ground_truth.length === 0 ? 'no ground truth' : truth.length === 0 ? 'no ground truth today' : caught ? 'caught' : 'FALSE-SAFE',
      }
    }),
  )

  if (landingsLog !== undefined) {
    const shas = pushedLandings(yield* fs.readFileString(landingsLog))
    const answered = yield* Effect.forEach(
      shas.slice(1),
      (sha, index) => Effect.map(ask({ from: shas[index] ?? '', to: sha }), result => ({ sha, ...result })),
      {
        concurrency: 4,
      },
    )
    // A commit this clone no longer has answers an empty diff: it is no landing to score.
    const rows = answered.filter(row => row.paths.length > 0)
    const report = { ...summarize(rows), falseSafe: scored.filter(row => row.verdict === 'FALSE-SAFE').length, bugs: scored }
    const out = flag('out')
    if (out !== undefined) yield* fs.writeFileString(out, `${JSON.stringify(report, undefined, 2)}\n`)
    const { rows: _rows, bugs: _bugs, ...headline } = report
    return console.log(JSON.stringify(headline))
  }
  const commits = yield* run([
    'log',
    '--no-graph',
    '-r',
    `::main@origin & committer_date(after:"${day} 00:00") & committer_date(before:"${day} 23:59:59")`,
    '-T',
    'commit_id ++ " " ++ committer.timestamp().format("%s") ++ "\\n"',
    '--reversed',
  ])
  const rows = Option.getOrElse(commits, () => '')
    .split('\n')
    .filter(line => line !== '')
    .map(line => line.split(' '))
    .map(([id = '', at = '0']) => ({ id, at: Number(at) }))
  const landings: Array<Array<{ readonly id: string; readonly at: number }>> = []
  for (const row of rows) {
    const last = landings.at(-1)?.at(-1)
    if (last !== undefined && row.at - last.at <= 120) landings.at(-1)?.push(row)
    else landings.push([row])
  }
  const replayed = yield* Effect.forEach(landings, landing =>
    Effect.map(ask({ from: `${landing[0]?.id ?? ''}-`, to: landing.at(-1)?.id ?? '' }), result => ({
      tip: (landing.at(-1)?.id ?? '').slice(0, 12),
      commits: landing.length,
      ...result,
    })),
  )

  const under = replayed.filter(row => row.gate !== undefined && row.gate <= budget).length
  const reasons = new Map<string, number>()
  for (const row of replayed) if (row.selection._tag === 'Full') reasons.set(row.selection.reason, (reasons.get(row.selection.reason) ?? 0) + 1)
  const report = {
    day,
    landings: replayed.length,
    underBudget: under,
    refused: Object.fromEntries(reasons),
    falseSafe: scored.filter(row => row.verdict === 'FALSE-SAFE').length,
    bugs: scored,
    rows: replayed.map(row => ({
      tip: row.tip,
      commits: row.commits,
      changes: row.changes,
      paths: row.paths,
      answer:
        row.selection._tag === 'Full'
          ? `Full ${row.selection.reason} ${row.selection.paths.slice(0, 2).join(',')}`
          : `${row.selection.files.length} files ${(row.selection.added ?? []).join('+')}`,
      gate: row.gate ?? null,
    })),
  }
  const out = flag('out')
  if (out !== undefined) yield* fs.writeFileString(out, `${JSON.stringify(report, undefined, 2)}\n`)
  console.log(JSON.stringify({ day, landings: report.landings, underBudget: under, refused: report.refused, falseSafe: report.falseSafe }))
})

interface LandingRow {
  readonly sha: string
  readonly paths: ReadonlyArray<string>
  readonly selection:
    | { readonly _tag: 'Full'; readonly reason: string; readonly paths: ReadonlyArray<string> }
    | { readonly _tag: 'Selected'; readonly files: ReadonlyArray<string>; readonly added?: ReadonlyArray<string>; readonly fallbacks?: ReadonlyArray<string> }
  readonly tests: number
  readonly files: number | undefined
}

/** Every pushed landing answered against one record: the full-run count and reasons, selection sizes, modelled seconds. */
const summarize = (rows: ReadonlyArray<LandingRow>) => {
  const rank = (values: ReadonlyArray<number>, at: number) =>
    [...values].sort((left, right) => left - right)[Math.max(0, Math.min(values.length - 1, Math.ceil(at * values.length) - 1))] ?? 0
  const reasons = new Map<string, number>()
  for (const row of rows) if (row.selection._tag === 'Full') reasons.set(row.selection.reason, (reasons.get(row.selection.reason) ?? 0) + 1)
  const sizes = rows.flatMap(row => (row.files === undefined ? [] : [row.files]))
  const tests = rows.map(row => row.tests)
  const fallbacksOf = (row: LandingRow) => (row.selection._tag === 'Selected' ? (row.selection.fallbacks ?? []) : [])
  return {
    landings: rows.length,
    full: rows.filter(row => row.selection._tag === 'Full').length,
    refused: Object.fromEntries(reasons),
    fallbacks: rows.flatMap(fallbacksOf),
    selectedFiles: { p50: rank(sizes, 0.5), p90: rank(sizes, 0.9) },
    testsSeconds: { p50: rank(tests, 0.5), p90: rank(tests, 0.9) },
    rows: rows.map(row => ({
      sha: row.sha,
      changes: row.paths.length,
      answer:
        row.selection._tag === 'Full'
          ? `Full ${row.selection.reason} ${row.selection.paths.slice(0, 2).join(',')}`
          : `${String(row.selection.files.length)} files ${(row.selection.added ?? []).join('+')}${fallbacksOf(row).length > 0 ? ` fallbacks ${fallbacksOf(row).join(',')}` : ''}`,
      tests: row.tests,
    })),
  }
}

Effect.runPromise(program.pipe(Effect.provide(NodeServices.layer))).catch((error: unknown) => {
  console.error(error)
  process.exitCode = 1
})
