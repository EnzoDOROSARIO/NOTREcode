import { Host } from '@maocode/host'
import { Effect, Path, Result, Schema } from 'effect'
import { type Check, CheckFailure, Checks } from '../check.ts'
import { Commands } from '../command.ts'

/** One `compare.ts --json` row; `baseline` is absent when this machine never recorded that key at another commit. */
const Comparison = Schema.Struct({
  key: Schema.String,
  baseline: Schema.optionalKey(Schema.Number),
  current: Schema.Number,
  deltaMb: Schema.Number,
  regressed: Schema.Boolean,
})
type Comparison = typeof Comparison.Type

/**
 * `bench/memory` measures the shipped CLI's `phys_footprint` per scenario (one-shot commands, the REPL idle and mid-turn, a
 * server with 1/3/10 concurrent turns) against a local mock LLM, and records it in `bench/memory/results/ledger.jsonl`
 * keyed by commit and machine. This check measures the current working copy the same way and compares against the last
 * recorded commit on this machine, so a change that costs 20 MB anywhere fails a periodic run instead of going unnoticed
 * (`plans/17-verification-debt.md` MEM1).
 *
 * The rule is `compare.ts`'s: a scenario regressed when its footprint median grew by more than 10 % AND more than 5 MB,
 * the noise the reference measurement saw (±3 MB at idle, ±15 MB mid-turn). One pass of every scenario is what fits the
 * runner's 300 s bound; when a row regresses it is measured once more before the check fails, because the REPL's
 * footprint swings with GC (one recorded scenario spanned 64–109 MB across five boots).
 */
export const memoryLedger: Check = {
  id: 'memory/ledger',
  title: 'Memory per scenario stays within 10 % / 5 MB of the last recorded commit on this machine',
  cost: 'none',
  slow: true,
  ledger: 'MEM1',
  requires: {
    platforms: ['darwin'],
    binaries: ['footprint', 'pgrep'],
    note: 'footprint and pgrep are macOS tools; the ledger is keyed by machine, so another machine has no baseline',
  },
  run: context =>
    Effect.gen(function* () {
      const path = yield* Path.Path
      const node = (yield* Host).execPath
      const directory = yield* Commands.tempDirectory('maocode-verify-memory-')
      const dist = path.join(directory, 'dist')
      const built = yield* Commands.run({
        command: node,
        args: [path.join(context.repoRoot, 'apps', 'cli', 'build.ts'), '--out-dir', dist, '--no-binaries'],
        cwd: context.repoRoot,
        timeoutMs: 300_000,
      })
      yield* Checks.requireThat(built.exitCode === 0, `the CLI build exited ${built.exitCode}`, Checks.tail(built.stdout, built.stderr))

      /** Measures the working copy's scenarios matching `only` into a candidate file, then compares it with the ledger. */
      const measureAndCompare = (options: { readonly name: string; readonly only: string | undefined; readonly runs: number; readonly timeoutMs: number }) =>
        Effect.gen(function* () {
          const candidate = path.join(directory, `${options.name}.jsonl`)
          const measured = yield* Commands.run({
            command: node,
            args: [
              path.join(context.repoRoot, 'bench', 'memory', 'run.ts'),
              '--dist',
              dist,
              '--runs',
              String(options.runs),
              '--out',
              candidate,
              ...(options.only === undefined ? [] : ['--only', options.only]),
            ],
            cwd: context.repoRoot,
            timeoutMs: options.timeoutMs,
          })
          yield* Checks.requireThat(measured.exitCode === 0, `the memory bench exited ${measured.exitCode}`, Checks.tail(measured.stdout, measured.stderr))
          const compared = yield* Commands.run({
            command: node,
            args: [path.join(context.repoRoot, 'bench', 'memory', 'compare.ts'), '--candidate', candidate, '--json'],
            cwd: context.repoRoot,
            timeoutMs: 120_000,
          })
          const rows = compared.stdout
            .split('\n')
            .filter(line => line.startsWith('['))
            .flatMap(line => Result.getOrElse(Schema.decodeUnknownResult(Schema.Array(Comparison))(JSON.parse(line)), () => []))
          return { rows, exitCode: compared.exitCode, evidence: Checks.tail(compared.stdout, compared.stderr, 20) }
        })

      const first = yield* measureAndCompare({ name: 'candidate', only: undefined, runs: 1, timeoutMs: 240_000 })
      const tailOf = (text: string) => text.trim().split('\n').slice(-4).join('\n')
      if (first.rows.length === 0)
        return yield* new CheckFailure({
          message: 'the memory bench produced no comparable row',
          hint: 'Run `node bench/memory/run.ts --runs 1 --out /tmp/m.jsonl && node bench/memory/compare.ts --candidate /tmp/m.jsonl` and fix what it names.',
          evidence: first.evidence,
        })
      // No row has a baseline on this machine: the ledger can prove neither a pass nor a regression, which is a skip.
      if (first.rows.length > 0 && first.rows.every(row => row.baseline === undefined))
        return Checks.skipped('the ledger has no entry for this machine yet; run `node bench/memory/run.ts --runs 5 --record` here')
      if (first.exitCode === 0)
        return Checks.passed(`${first.rows.length} scenario(s) within 10 % / 5 MB of the last recorded commit on this machine`, tailOf(first.evidence))

      // A regression is re-measured once, on just those scenarios: the metric is noisy at one boot, and a flaky check is
      // worse than a slower one. One extra boot (not two) keeps the whole check inside the runner's 300 s bound, and
      // `serve.after` is left out of it: a boot of it takes ~55 s (a 30 s stream and a 15 s settle).
      const regressed = first.rows.filter(row => row.regressed)
      const scenarios = [...new Set(regressed.map(row => row.key.split('|')[1] ?? ''))].filter(name => name !== '' && name !== 'serve.after')
      const onlyServeAfter = regressed.length > 0 && scenarios.length === 0
      const second = onlyServeAfter
        ? { rows: regressed, exitCode: 1, evidence: first.evidence }
        : yield* measureAndCompare({ name: 'rematch', only: scenarios.join(','), runs: 1, timeoutMs: 180_000 })
      const confirmed = second.rows.filter(row => row.regressed)
      if (confirmed.length > 0)
        return yield* new CheckFailure({
          message: `the memory ledger regressed against the last recorded commit on this machine: ${confirmed.map(row => row.key).join(', ')}`,
          hint: 'If the regression is deliberate, run `node bench/memory/run.ts --runs 5 --record` and say why in the change description; otherwise find what allocates more.',
          evidence: `first pass:\n${first.evidence}\nsecond pass:\n${second.evidence}`,
        })
      return Checks.passed(
        `${first.rows.length} scenario(s) within 10 % / 5 MB of the last recorded commit on this machine (${scenarios.join(', ')} re-measured once)`,
        tailOf(first.evidence),
      )
    }),
}

/** One `bench/memory/growth.ts` line: heap after GC at the baseline round and at the last round. */
const GrowthReport = Schema.Struct({
  row: Schema.Literal('MEM2'),
  turns: Schema.Number,
  baselineRound: Schema.Number,
  baselineHeapMb: Schema.Number,
  finalHeapMb: Schema.Number,
  growthMb: Schema.Number,
  maxGrowthMb: Schema.Number,
  verdict: Schema.Literals(['pass', 'fail']),
  samples: Schema.Array(Schema.Struct({ round: Schema.Number, heapMb: Schema.Number })),
})
type GrowthReport = typeof GrowthReport.Type

const growthTurns = 40
const growthBaselineRound = 10
const growthBoundMb = 8

/**
 * `bench/memory/growth.ts` is the same churn a long-lived `mao serve` sees: every round runs one scripted turn and one
 * `threads.watch` subscribe/unsubscribe cycle in one runtime, forces a full GC, and reads the heap at round 10 and round
 * 40. The ledger check (`memory/ledger`) measures footprint per scenario against the last recorded commit; this one
 * catches a slower class of defect the commit-to-commit delta cannot see: something retained per turn, so the heap grows
 * with use while any single scenario stays inside its baseline. Measured on the reference machine: +1.2–1.3 MB over the
 * 30 rounds, against the 8 MB bound (a GC cycle moves the reading by well under a MB).
 */
export const memoryGrowth: Check = {
  id: 'memory/growth',
  title: 'Heap after GC stays flat across repeated scripted turns and threads.watch cycles',
  cost: 'none',
  slow: true,
  ledger: 'MEM2',
  requires: {
    platforms: ['darwin', 'linux'],
    note: 'boots the in-process runtime and forces V8 GC, which needs a Node runtime (not Bun or a compiled binary)',
  },
  run: context =>
    Effect.gen(function* () {
      const path = yield* Path.Path
      const node = (yield* Host).execPath
      const bench = path.join(context.repoRoot, 'bench', 'memory', 'growth.ts')
      const measured = yield* Commands.run({
        command: node,
        args: [
          '--expose-gc',
          bench,
          '--turns',
          String(growthTurns),
          '--baseline-round',
          String(growthBaselineRound),
          '--max-growth-mb',
          String(growthBoundMb),
          '--json',
        ],
        cwd: context.repoRoot,
        timeoutMs: 180_000,
      })
      const line = measured.stdout
        .split('\n')
        .map(text => text.trim())
        .filter(text => text.startsWith('{'))
        .at(-1)
      if (line === undefined)
        return yield* new CheckFailure({
          message: `the memory-growth bench printed no report (it exited ${measured.exitCode})`,
          hint: `Run \`${node} --expose-gc bench/memory/growth.ts --json\` by hand; the bench fails before its first sample when the runtime cannot boot.`,
          evidence: Checks.tail(measured.stdout, measured.stderr),
        })
      const report = Result.getOrElse(Schema.decodeUnknownResult(Schema.fromJsonString(GrowthReport))(line), () => undefined)
      if (report === undefined)
        return yield* new CheckFailure({
          message: 'the memory-growth bench printed a report this check cannot decode',
          hint: 'The check and bench/memory/growth.ts disagree on the JSON shape; keep them in one change.',
          evidence: line,
        })
      if (measured.exitCode !== 0 || report.verdict === 'fail')
        return yield* new CheckFailure({
          message: `heap after GC grew ${report.growthMb} MB between round ${report.baselineRound} and round ${report.turns} of scripted turns and threads.watch cycles (bound ${report.maxGrowthMb} MB)`,
          hint: 'Find what is retained per turn: a subscription that never releases, a cache keyed by thread or run, or a listener added per turn. Run `node --expose-gc bench/memory/growth.ts --json` and inspect the two samples.',
          evidence: line,
        })
      return Checks.passed(
        `heap after GC stayed at ${report.baselineHeapMb} → ${report.finalHeapMb} MB (${report.growthMb} MB, bound ${report.maxGrowthMb} MB) across ${report.turns} turns and as many threads.watch cycles`,
        line,
      )
    }),
}
