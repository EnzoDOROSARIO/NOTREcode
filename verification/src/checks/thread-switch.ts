import { Host } from '@maocode/host'
import { Effect, Path, Result, Schema } from 'effect'
import { type Check, CheckFailure, Checks } from '../check.ts'
import { Commands } from '../command.ts'

/**
 * `plans/03-harness.md` "Performance budgets": cached thread switch (UI), click → first painted frame, `< 50 ms`, also
 * away from a long thread; VISION 10.13 words it as "switching to a cached thread takes under 50 ms, also away from a
 * 1000-message thread". `bench/perf-budgets-2026-11-25/thread-switch.ts` is that measurement — it seeds a scratch home
 * over the SDK, starts the real web dev entry, drives Chromium through the app's own `#select-<threadId>` rows and
 * reports `paintedMs`, the first frame after the last message is drawn — and this check runs it for both message counts
 * plans/03 names, so the claim is re-measured instead of re-read (`plans/17` VISION 10.13 row).
 *
 * `paintedMs` is the clock the budget reads: `drawnMs` stops when the marker is in the DOM, and `ms` adds one empty
 * frame of scheduling after the paint. The bench states the same budget and exits non-zero on a miss; the check judges
 * the record itself, so a report names the direction, the message count and both numbers.
 */

/** The record `thread-switch.ts` logs: only the fields this check reads, decoded once at the boundary. */
const Logged = Schema.Struct({
  longThreadMessages: Schema.Number,
  byDirection: Schema.Struct({
    toLong: Schema.Struct({ paintedMedianMs: Schema.Number }),
    toShort: Schema.Struct({ paintedMedianMs: Schema.Number }),
  }),
})
type Logged = typeof Logged.Type

/** What one run says, in the units the budget is stated in. */
export interface ThreadSwitchReport {
  /** The thread the switch goes away from was seeded with this many messages (plans/03: 200 and 1000). */
  readonly longThreadMessages: number
  readonly paintedToLongMs: number
  readonly paintedToShortMs: number
}

export interface ThreadSwitchVerdict {
  readonly report: ThreadSwitchReport
  readonly passed: boolean
  /** One line per direction over the budget, each naming the message count, the measured median and the budget. */
  readonly over: ReadonlyArray<string>
  readonly line: string
}

/** The message counts plans/03 states the claim over: a short long-thread, and the 1000-message one VISION 10.13 names. */
const messageCounts: ReadonlyArray<number> = [200, 1000]
/** Switches per direction after the cold open: four samples move the median by a frame, and the run stays cheap. */
const switches = 4
/** How many times the bench reported, per message count: a check failure quotes both numbers. */
const budgetMs = 50

/**
 * The parser and the comparator, as one seam the check and its test share: the bench's log in, a verdict out, no browser
 * needed to decide whether a median plans/03 states is met.
 */
export class ThreadSwitchBudget {
  /** The budget `plans/03` states for a cached thread switch, in ms. */
  static readonly budgetMs = budgetMs

  /**
   * The record the bench logs, or `undefined` when it logged none (the dev server or the browser died, so there is nothing
   * to judge). The last record wins: a retried run logs more than one.
   */
  static parse(output: string): ThreadSwitchReport | undefined {
    const lines = output
      .split('\n')
      .map(line => line.trim())
      .filter(line => line.startsWith('{'))
    const last = lines.at(-1)
    if (last === undefined) return undefined
    const decoded = Schema.decodeUnknownResult(Schema.fromJsonString(Logged))(last)
    if (Result.isFailure(decoded)) return undefined
    return {
      longThreadMessages: decoded.success.longThreadMessages,
      paintedToLongMs: decoded.success.byDirection.toLong.paintedMedianMs,
      paintedToShortMs: decoded.success.byDirection.toShort.paintedMedianMs,
    }
  }

  /**
   * The comparator: plans/03 states the budget as `< 50 ms`, so a median at the budget is already over it, and a line
   * always carries the message count, the median and the budget (`plans/03`: the number, not "slow").
   */
  static judge(options: { readonly report: ThreadSwitchReport; readonly budgetMs: number }): ThreadSwitchVerdict {
    const directions = [
      { name: 'to the long thread', paintedMs: options.report.paintedToLongMs },
      { name: 'to the short thread', paintedMs: options.report.paintedToShortMs },
    ]
    const numbers = `${options.report.longThreadMessages} messages`
    const over = directions
      .filter(direction => !(direction.paintedMs < options.budgetMs))
      .map(
        direction =>
          `${numbers}, click ${direction.name}: median ${direction.paintedMs} ms to the first painted frame, against a budget of < ${options.budgetMs} ms`,
      )
    return {
      report: options.report,
      passed: over.length === 0,
      over,
      line: `${numbers}: ${directions.map(direction => `${direction.name} ${direction.paintedMs} ms`).join(', ')} painted (budget < ${options.budgetMs} ms)`,
    }
  }
}

/** One bench script, run once per message count: the record it logs and the output a failure quotes. */
const measure = (options: { readonly repoRoot: string; readonly messages: number; readonly timeoutMs: number }) =>
  Effect.gen(function* () {
    const path = yield* Path.Path
    const node = (yield* Host).execPath
    const ran = yield* Commands.run({
      command: node,
      args: [path.join(options.repoRoot, 'bench', 'perf-budgets-2026-11-25', 'thread-switch.ts'), String(switches), String(options.messages)],
      cwd: options.repoRoot,
      env: { NODE_NO_WARNINGS: '1', MAOCODE_OPEN: '0' },
      timeoutMs: options.timeoutMs,
    })
    return { report: ThreadSwitchBudget.parse(`${ran.stdout}\n${ran.stderr}`), exitCode: ran.exitCode, evidence: Checks.tail(ran.stdout, ran.stderr, 20) }
  })

export const threadSwitchCheck: Check = {
  id: 'web/thread-switch',
  title: 'A cached thread switch paints its first frame under 50 ms, at 200 and at 1000 messages',
  cost: 'machine',
  slow: true,
  ledger: '10.13',
  requires: {
    note: 'starts the web dev server and drives Chromium through Playwright twice (a scratch home each), so it needs a quiet machine',
  },
  run: context =>
    Effect.gen(function* () {
      const measured = yield* Effect.forEach(messageCounts, messages => measure({ repoRoot: context.repoRoot, messages, timeoutMs: 150_000 }))
      const missing = measured.filter(entry => entry.report === undefined)
      if (missing.length > 0)
        return yield* new CheckFailure({
          message: `${missing.length} of ${messageCounts.length} thread-switch runs logged no record (exit codes ${measured.map(entry => entry.exitCode).join(', ')})`,
          hint: `Run \`node bench/perf-budgets-2026-11-25/thread-switch.ts ${switches} 200\` by hand: a dev server that never prints READY, or a Chromium that never starts, is the usual cause.`,
          evidence: missing.map(entry => entry.evidence).join('\n---\n'),
        })
      const reports = measured.flatMap(entry => (entry.report === undefined ? [] : [entry.report]))
      const verdicts = reports.map(report => ThreadSwitchBudget.judge({ report, budgetMs }))
      const over = verdicts.flatMap(verdict => verdict.over)
      const evidence = verdicts.map(verdict => verdict.line).join('\n')
      if (over.length > 0)
        return yield* new CheckFailure({
          message: `${over.length} cached thread switch(es) over the budget: ${over.join('; ')}`,
          hint: 'Find what the switch re-renders: the sidebar row, the timeline window or the run control on a thread that did not change. A loaded machine is a re-run, not a number.',
          evidence,
        })
      return Checks.passed(
        `${messageCounts.length} message count(s) under ${budgetMs} ms to the first painted frame, cold open and warm-up discarded`,
        evidence,
      )
    }),
}
