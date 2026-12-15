import { Host } from '@notrecode/host'
import { Effect, Option, Path, Stream } from 'effect'
import { ChildProcess, ChildProcessSpawner } from 'effect/process'
import { type Check, CheckFailure, Checks } from '../check.ts'
import { Commands } from '../command.ts'

/**
 * How many runs the rate is measured over, and the most timeouts a passing run may have. plans/17 PI4 recorded the phone
 * pass's config save timing out in about 4 of 10 runs under load average ~17, before isolated children were stopped in the
 * background; one in twenty is the residue a loaded machine may still show, so anything above it is a real stall.
 */
const runs = 20
const allowedTimeouts = 1

/**
 * A vitest timeout, exactly as vitest and Playwright word it: the file's own `Hook timed out in 2000ms` (the form PI4's
 * four failures took) and a page wait's `Timeout 30000ms exceeded`. Anchored on the unit so a duration printed by some
 * other line — a test's `41s`, a bench's `1200ms` — is not mistaken for one.
 */
const timeoutPattern = /timed out in \d+\s?ms|Timeout \d+\s?ms exceeded/iu

/** One run of the test file, reduced to what the rate counts. */
export interface RunOutcome {
  readonly exitCode: number
  readonly timedOut: boolean
}

/** The rate a set of runs produced and whether it holds: the verdict the check reports and its test pins down. */
export interface Verdict {
  readonly runs: number
  readonly timeouts: number
  /** Runs that went red without timing out: a broken test, not a slow one, and never excused by the rate. */
  readonly failures: number
  readonly rate: string
  readonly ok: boolean
  readonly line: string
}

/** The tolerance as one sentence the report and a failure both carry. */
const boundLine = `a rate above ${allowedTimeouts}/${runs}, or a run that failed without timing out, fails this check`

/**
 * plans/17 PI4's first half: `apps/web/test/plugins.system.test.ts` — the settings page's plugin list, the install form and
 * the info sheet's Schema form, on a desktop and a phone viewport — is the slowest browser test notrecode has, and before
 * isolated children were stopped in the background it timed out at the phone pass's configuration save in about 4 of 10
 * runs under load. One green run proves nothing about that; this reads the rate over repeated runs.
 *
 * The tolerance, the way a run is classified and the rate line are one seam, so the check's own test decides them without
 * spawning a browser: `outcome` reads a run's output, `judge` turns the runs into a verdict.
 */
export class PluginsUnderLoad {
  static readonly runs = runs
  static readonly allowedTimeouts = allowedTimeouts

  /** What one run was: its exit code, and whether its output says it timed out rather than failed. */
  static outcome(run: { readonly exitCode: number; readonly stdout: string; readonly stderr: string }): RunOutcome {
    return { exitCode: run.exitCode, timedOut: timeoutPattern.test(`${run.stdout}\n${run.stderr}`) }
  }

  /** The rate over the runs, and the verdict: `ok` only when the timeouts stay at or under the bound and nothing broke. */
  static judge(outcomes: ReadonlyArray<RunOutcome>): Verdict {
    const timeouts = outcomes.filter(outcome => outcome.timedOut).length
    const failures = outcomes.filter(outcome => outcome.exitCode !== 0 && !outcome.timedOut).length
    const count = outcomes.length
    const percent = count === 0 ? 0 : Math.round((timeouts / count) * 100)
    const rate = `${timeouts}/${count} (${percent}%)`
    const broken = failures === 0 ? '' : `; ${failures} run(s) failed without timing out`
    return {
      runs: count,
      timeouts,
      failures,
      rate,
      ok: timeouts <= allowedTimeouts && failures === 0,
      line: `plugins.system.test.ts timed out in ${rate} run(s)${broken}; ${boundLine}`,
    }
  }
}

/** How long one run may take before the check itself calls it: ten times the 28 s a run took on an idle machine (2026-11-30). */
const runTimeoutMs = 300_000

/**
 * plans/17 PI4: the settings > plugins system test, run 20 times while every core of the machine is busy with `stress-ng`,
 * reporting the timeout rate and failing above 1 in 20. It is the only place the "isolated children are stopped in the
 * background, so a save no longer waits for them" claim is measured under contention instead of remembered.
 *
 * The load is one `comma stress-ng --cpu <nproc>` for the whole loop, killed by its own process group when the check
 * ends (never by pattern) and bounded by `--timeout` in case the check is killed first. A run is sequential: parallel
 * runs would contend with each other instead of with the load, and the rate would stop meaning anything.
 *
 * A run takes ~40 s idle and longer under load, so this needs the runner's raised bound:
 * `pnpm run verify:periodic --only web/plugins-under-load --timeout-ms 3600000`.
 */
export const webPluginsUnderLoad: Check = {
  id: 'web/plugins-under-load',
  title: 'The settings > plugins system test keeps its timeout rate at or under 1 in 20 while every core is busy',
  cost: 'machine',
  slow: true,
  ledger: 'PI4',
  requires: {
    platforms: ['linux'],
    binaries: ['comma', 'nproc', 'pnpm'],
    note: '20 browser runs of the real dev server + Chromium under `stress-ng` on every core (one run measured 28 s on the Linux box on 2026-11-30, so ~10 min idle and more under load); `comma` runs the `stress-ng` Nix package',
  },
  run: context =>
    Effect.gen(function* () {
      const path = yield* Path.Path
      const host = yield* Host
      const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
      const testFile = path.join(context.repoRoot, 'apps', 'web', 'test', 'plugins.system.test.ts')

      const cores = yield* Commands.run({ command: 'nproc', args: [], timeoutMs: 10_000 })
      yield* Checks.requireThat(cores.exitCode === 0, `nproc exited ${cores.exitCode}`, Checks.tail(cores.stdout, cores.stderr))
      const cpu = cores.stdout.trim()

      // A backstop only: the finalizer below stops the load as soon as the loop ends.
      const load = yield* spawner
        .spawn(
          ChildProcess.make('comma', ['stress-ng', '--cpu', cpu, '--timeout', `${(runs * runTimeoutMs) / 1000}s`], {
            detached: true,
            stdin: 'ignore',
            stdout: 'ignore',
            stderr: 'pipe',
          }),
        )
        .pipe(
          Effect.mapError(
            error =>
              new CheckFailure({
                message: `\`comma stress-ng\` could not start: ${error.message}`,
                hint: 'Install `comma` (the Nix `,` wrapper) or put it on PATH; the report says which requirement was missing.',
              }),
          ),
        )
      yield* Effect.addFinalizer(() => host.signalGroup({ pid: load.pid, signal: 'SIGKILL' }).pipe(Effect.ignore))
      // The load must be busy before the first run counts, or the rate measures an idle machine. `comma` may install the
      // package first, so this waits on stress-ng's own first line rather than on a duration; a stream that cannot be read
      // is the same verdict as a line that never came, and the failure below says what to run.
      const started = yield* load.stderr.pipe(
        Stream.decodeText,
        Stream.splitLines,
        Stream.filter(line => line.includes('stress-ng: info:')),
        Stream.runHead,
        Effect.timeoutOption('180 seconds'),
        Effect.catch(() => Effect.succeed(Option.none())),
      )
      if (Option.isNone(started))
        return yield* new CheckFailure({
          message: '`comma stress-ng` never reported for work: the load this check measures against was not running',
          hint: 'Run `comma stress-ng --cpu $(nproc) --timeout 60s` by hand; a first run that has to install the package can outlast the wait.',
        })

      const outcomes: Array<RunOutcome> = []
      const timedOut: Array<string> = []
      for (let run = 1; run <= runs; run++) {
        const result = yield* Commands.run({
          command: 'pnpm',
          args: ['exec', 'vitest', 'run', '--project', 'system', testFile],
          cwd: context.repoRoot,
          timeoutMs: runTimeoutMs,
        })
        const outcome = PluginsUnderLoad.outcome(result)
        outcomes.push(outcome)
        if (outcome.timedOut) timedOut.push(`run ${run}: ${Checks.tail(result.stdout, result.stderr, 6)}`)
      }
      yield* host.signalGroup({ pid: load.pid, signal: 'SIGKILL' }).pipe(Effect.ignore)

      const verdict = PluginsUnderLoad.judge(outcomes)
      const evidence = [verdict.line, ...timedOut.slice(0, 3)].join('\n')
      if (!verdict.ok)
        return yield* new CheckFailure({
          message: `${verdict.line}`,
          hint: 'A timeout means the page waited on something that runs in the background: read the run in the evidence, then `pnpm exec vitest run --project system apps/web/test/plugins.system.test.ts` under `comma stress-ng --cpu $(nproc)` by hand.',
          evidence,
        })

      return Checks.passed(verdict.line, evidence)
    }),
}
