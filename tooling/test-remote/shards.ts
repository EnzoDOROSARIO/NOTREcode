/* oxlint-disable antislop/no-export-bag -- this module is the one shard seam: the entry point and the tests share the split, the merge and the line prefixer. */
import { Effect } from 'effect'
import type { RemoteWorker } from './worker.ts'

export interface Shard {
  readonly index: number
  readonly total: number
}

/**
 * The shards a run queues: by default one per worker slot (the old split), or `--shards N` many small shards, or only
 * the `--only` indexes a resumed baseline still needs. Vitest derives each chunk from the file list its own filters
 * produced, so the split needs no inventory of this repository and stays correct when a run is narrowed with file
 * filters. The queue assigns shards to whichever worker slot frees up; nothing here binds a shard to a worker.
 */
export const planShards = (input: {
  readonly workers: ReadonlyArray<Pick<RemoteWorker, 'workerId' | 'slots'>>
  readonly shards?: number | undefined
  readonly only?: ReadonlyArray<number> | undefined
}): ReadonlyArray<Shard> => {
  const fallback = input.workers.reduce((count, worker) => count + Math.max(1, worker.slots), 0)
  const total = input.shards !== undefined && Number.isInteger(input.shards) && input.shards > 0 ? input.shards : Math.max(1, fallback)
  const indexes =
    input.only === undefined
      ? Array.from({ length: total }, (_, index) => index + 1)
      : [...new Set(input.only)].filter(index => Number.isInteger(index) && index >= 1 && index <= total).sort((left, right) => left - right)

  return indexes.map(index => ({ index, total }))
}

/**
 * `--shard` is what makes several workers hold disjoint files; `--passWithNoTests` keeps a shard green when the file
 * filters leave its chunk empty. A lone worker keeps the plain single run, so one remote machine behaves as before.
 */
export const shardArgs = (shard: Shard): ReadonlyArray<string> => (shard.total > 1 ? [`--shard=${shard.index}/${shard.total}`, '--passWithNoTests'] : [])

/**
 * How long one shard may run before the coordinator kills it. The typecheck and the preflight fit half an hour on any worker; the
 * `system` and `acceptance` projects drive real browsers, servers and CLIs and do not (2026-12-14: the system baseline's
 * two shards were both killed at 30 minutes, so `main-system/reds.txt` was never written and every gate counted main's
 * system reds as new). Their shard wall is 90 minutes, inside `main-system.ts`'s own `timeout 7200`: the run that first
 * proved the wall (2026-12-14) was still going after 59 minutes on two workers. One call can ask for another wall through
 * `shardTimeoutSeconds`.
 */
export const shardTimeoutMs = (input: { readonly project: string; readonly overrideSeconds?: number | undefined }) =>
  input.overrideSeconds !== undefined && input.overrideSeconds > 0
    ? input.overrideSeconds * 1000
    : input.project === 'system' || input.project === 'acceptance'
      ? 90 * 60_000
      : 30 * 60_000

/**
 * `NOTRECODE_TEST_REMOTE_SHARD_TIMEOUT_SECONDS`: one wall for every shard this call sends, for a one-off run that needs
 * longer (or shorter) than its project's default. Empty, zero or junk keeps the default rather than failing the run.
 */
export const shardTimeoutSeconds = (raw: string | undefined): number | undefined => {
  const seconds = Number(raw ?? '')
  return Number.isFinite(seconds) && seconds > 0 ? seconds : undefined
}

/** The line `worker.sh` writes once it holds a slot lock and is about to run the shard, not when the run is queued. */
export const shardStartedMarker = '[remote] started'

/** What `worker.sh` writes when `NOTRECODE_TEST_REMOTE_TRY_SLOT=1` finds no free slot on its host (exit 75). */
export const shardBusyMarker = '[remote] busy'

export interface ShardTranscript {
  readonly stdout: ReadonlyArray<string>
  readonly stderr: ReadonlyArray<string>
}

export interface ShardRun {
  readonly workerId: string
  readonly shard: Shard
  readonly exitCode: number
  readonly timedOut: boolean
  readonly seconds: number
  readonly transcript: ShardTranscript
  /** The red test ids the finished shard reported, as the baseline's partial result carries them. */
  readonly reds?: ReadonlyArray<string> | undefined
  /** Whether the shard printed Vitest's summary: a shard without one is not finished and resumes next tick. */
  readonly hasSummary?: boolean | undefined
  /** The worker this shard was planned for, when a wall or host failure moved it to another one. */
  readonly reroutedFrom?: string | undefined
}

// oxlint-disable-next-line eslint/no-control-regex -- ANSI colour escape that Vitest prints around every report line
const ansiPattern = /\x1b\[[0-9;]*m/gu

/** One ` FAIL  <project>  <file> > <test>` line as the red test id main-system records, or none for any other line. */
export const redIdOfLine = (raw: string): string | undefined => {
  const line = raw.replace(ansiPattern, '')
  const found = /^\s*FAIL\s+(.+?)\s*$/u.exec(line)
  if (found === null) return undefined
  const rest = (found[1] ?? '')
    .replace(/^\|?[a-z]+\|?\s+/u, '')
    .replace(/\s+\[[^\]]*\]$/u, '')
    .replace(/\s+[0-9]+ms$/u, '')
  return /^[^\s]+\.test\.[cm]?[jt]sx?( > |$)/u.test(rest) ? rest : undefined
}

/**
 * Whether one line marks a Vitest shard finished: its `Tests  N passed | M failed (...)` summary, or the exit-0 line of
 * an empty selection (`--passWithNoTests`), which is a green shard with nothing to run.
 */
export const hasSummaryLine = (raw: string): boolean => {
  const line = raw.replace(ansiPattern, '')
  return /^\s*Tests\s+[0-9]/u.test(line) || /^\s*No test files found, exiting with code 0\s*$/u.test(line)
}

/**
 * Whether a job's finished marker is Vitest's summary line. Only a Vitest project prints one: the typecheck and the
 * preflight end when their exit status arrives, so demanding a summary there retried a finished worker.
 */
export const jobNeedsVitestSummary = (project: string): boolean => project !== 'typecheck' && project !== 'preflight'

/** A shard no worker could take: every candidate failed to hold the connection. */
export interface ShardFailure {
  readonly shard: Shard
  readonly workerId: string
  readonly message: string
}

/** A worker that never joined. Its shard is planned again on the workers that did, so the run keeps its coverage. */
export interface UnconnectedWorker {
  readonly workerId: string
  readonly message: string
}

export interface MergedShards {
  readonly exitCode: number
  readonly lines: ReadonlyArray<string>
}

const indent = (lines: ReadonlyArray<string>, channel: string) => lines.map(line => `  ${channel} ${line}`)

/**
 * The verdict for one planned shard. `green` and `red` are a run that answered; `unplaced` is a shard no worker could
 * take; `twice` and `missing` are the plan-level holes a count of rows cannot see.
 */
type ShardVerdict =
  | { readonly _tag: 'green'; readonly shard: Shard; readonly run: ShardRun }
  | { readonly _tag: 'red'; readonly shard: Shard; readonly run: ShardRun }
  | { readonly _tag: 'unplaced'; readonly shard: Shard; readonly failure: ShardFailure }
  | { readonly _tag: 'twice'; readonly shard: Shard; readonly rows: number }
  | { readonly _tag: 'missing'; readonly shard: Shard }

interface Coverage {
  /** Findings that are not about one index: no rows at all, or rows from two different plans. */
  readonly problems: ReadonlyArray<string>
  /** The plan's shard count, from the rows themselves; `0` when the rows cannot say. */
  readonly total: number
  readonly verdicts: ReadonlyArray<ShardVerdict>
}

/**
 * Coverage is a claim about the plan, not about the rows: the plan asked for shards `1..total`, so a green run is one
 * result per index, every index present, from one plan. Counting rows instead answers "did every planned shard run?"
 * with the same rows that may be missing or doubled — `0/0 shards green` for a fan-out that returned nothing, and two
 * copies of `1/2` for a run that lost its second shard.
 *
 * An empty Vitest selection inside a real shard is not a missing execution: `--passWithNoTests` makes that chunk exit 0
 * on purpose, so it stays a green row here and no transcript is read.
 */
const coverageOf = (input: {
  readonly project: string
  readonly runs: ReadonlyArray<ShardRun>
  readonly failures: ReadonlyArray<ShardFailure>
  readonly expected?: ReadonlyArray<Shard> | undefined
}): Coverage => {
  const rows: ReadonlyArray<{ readonly shard: Shard; readonly run?: ShardRun; readonly failure?: ShardFailure }> = [
    ...input.runs.map(run => ({ shard: run.shard, run })),
    ...input.failures.map(failure => ({ shard: failure.shard, failure })),
  ]
  if (rows.length === 0)
    return {
      problems: [
        `[remote] ${input.project}: no shard reported a result: no worker ran a shard, so this run proves nothing; rerun test:remote and read the connection messages above if a worker dropped`,
      ],
      total: 0,
      verdicts: [],
    }
  const totals = [...new Set(rows.map(row => row.shard.total))]
  if (totals.length > 1)
    return {
      problems: [
        `[remote] coverage: shards disagree on the total: ${rows.map(row => `${row.shard.index}/${row.shard.total}`).join(', ')}; one run plans one total for every shard, so these rows come from two plans and neither is complete`,
      ],
      total: 0,
      verdicts: [],
    }
  const total = totals[0] ?? 0
  const problems: Array<string> = []
  const outside = [...new Set(rows.map(row => row.shard.index))].filter(index => index < 1 || index > total).sort((left, right) => left - right)
  if (outside.length > 0)
    problems.push(`[remote] coverage: shard ${outside.map(index => `${index}/${total}`).join(', ')} is outside 1..${total}; the plan never had it`)
  const expected = input.expected ?? Array.from({ length: total }, (_, index) => ({ index: index + 1, total }))
  const verdicts: Array<ShardVerdict> = []
  for (const shard of expected) {
    const index = shard.index
    const at = rows.filter(row => row.shard.index === index)
    if (at.length === 0) {
      problems.push(`[remote] coverage: shard ${index}/${total} has no result: no worker reported it`)
      verdicts.push({ _tag: 'missing', shard })
      continue
    }
    if (at.length > 1) {
      problems.push(`[remote] coverage: shard ${index}/${total} answered ${at.length} times: one result or failure per shard is what proves coverage`)
      verdicts.push({ _tag: 'twice', shard, rows: at.length })
      continue
    }
    const [row] = at
    if (row === undefined) continue
    if (row.failure !== undefined) verdicts.push({ _tag: 'unplaced', shard, failure: row.failure })
    else if (row.run !== undefined) verdicts.push({ _tag: row.run.exitCode === 0 && !row.run.timedOut ? 'green' : 'red', shard, run: row.run })
  }
  return { problems, total, verdicts }
}

/**
 * One row per planned shard, in plan order, so the answer survives a log a person scrolls: what ran where, where a
 * shard moved from, and what the run says about that shard. Padding is derived from the cells alone, so the same rows
 * always print the same table.
 */
const verdictTable = (input: { readonly project: string; readonly verdicts: ReadonlyArray<ShardVerdict> }): ReadonlyArray<string> => {
  const columns = ['shard', 'worker', 'moved from', 'result'] as const
  const rows = input.verdicts.map(verdict => {
    const shard = `${verdict.shard.index}/${verdict.shard.total}`
    if (verdict._tag === 'green' || verdict._tag === 'red')
      return {
        shard,
        worker: verdict.run.workerId,
        'moved from': verdict.run.reroutedFrom ?? '-',
        result: verdict._tag === 'green' ? 'green' : verdict.run.timedOut ? 'timed out' : `exit ${verdict.run.exitCode}`,
      }
    if (verdict._tag === 'unplaced') return { shard, worker: verdict.failure.workerId, 'moved from': '-', result: 'unplaced' }
    if (verdict._tag === 'twice') return { shard, worker: '-', 'moved from': '-', result: `reported ${verdict.rows} times` }
    return { shard, worker: '-', 'moved from': '-', result: 'missing' }
  })
  const cells = [{ shard: 'shard', worker: 'worker', 'moved from': 'moved from', result: 'result' }, ...rows]
  const widths = columns.map(column => Math.max(...cells.map(cell => cell[column].length)))
  const render = (cell: (typeof cells)[number]) =>
    columns.map((column, at) => (at === columns.length - 1 ? cell[column] : cell[column].padEnd(widths[at] ?? 0))).join('  ')
  return [`[remote] verdict for ${input.project}:`, ...cells.map(cell => `[remote]   ${render(cell)}`)]
}

const redName = (verdict: Exclude<ShardVerdict, { readonly _tag: 'green' }>) => {
  const shard = `shard ${verdict.shard.index}/${verdict.shard.total}`
  if (verdict._tag === 'red') return `${shard} on ${verdict.run.workerId}`
  if (verdict._tag === 'unplaced') return `${shard} unplaced`
  if (verdict._tag === 'twice') return `${shard} reported ${verdict.rows} times`
  return `${shard} missing`
}

/**
 * One report for the whole fan-out: what ran where, the tail of every shard's own output, the workers that never joined
 * and the shards that never found a worker. A shard that moved keeps both names, so a green run still shows the worker
 * that did not answer. The last line is green only when the plan is covered (`coverageOf`); anything else exits nonzero.
 */
export const mergeShardRuns = (input: {
  readonly project: string
  readonly runs: ReadonlyArray<ShardRun>
  readonly failures?: ReadonlyArray<ShardFailure>
  readonly unconnected?: ReadonlyArray<UnconnectedWorker>
  /** The shards this run was asked for: a resumed baseline expects only the missing ones, not 1..total. */
  readonly expected?: ReadonlyArray<Shard> | undefined
}): MergedShards => {
  const failures = input.failures ?? []
  const unconnected = input.unconnected ?? []
  const workers = [...new Set(input.runs.map(run => run.workerId))].sort()
  const lines: Array<string> = []
  for (const worker of unconnected) lines.push(`[remote] ${worker.workerId} did not connect: ${worker.message}; its work moved to the workers that did`)
  if (workers.length > 0) lines.push(`[remote] ${input.project}: ${input.runs.length} shards on ${workers.join(', ')}`)
  else lines.push(`[remote] ${input.project}: no worker ran a shard`)
  for (const run of input.runs) {
    const status = run.timedOut ? 'timed out' : `exit ${run.exitCode}`
    const moved = run.reroutedFrom === undefined ? '' : ` (moved from ${run.reroutedFrom})`
    lines.push(`[remote] shard ${run.shard.index}/${run.shard.total} on ${run.workerId}${moved}: ${status} in ${run.seconds.toFixed(1)}s`)
    lines.push(...indent(run.transcript.stdout, '[stdout]'))
    lines.push(...indent(run.transcript.stderr, '[stderr]'))
  }
  for (const failure of failures) lines.push(`[remote] shard ${failure.shard.index}/${failure.shard.total} unplaced on ${failure.workerId}: ${failure.message}`)
  const coverage = coverageOf({ project: input.project, runs: input.runs, failures, expected: input.expected })
  lines.push(...coverage.problems)
  const red = coverage.verdicts.filter(verdict => verdict._tag !== 'green')
  if (coverage.verdicts.length > 0) lines.push(...verdictTable({ project: input.project, verdicts: coverage.verdicts }))
  if (coverage.total > 0 && red.length === 0) lines.push(`[remote] ${coverage.total}/${coverage.total} shards green`)
  else if (coverage.total > 0) lines.push(`[remote] ${red.length} of ${coverage.total} shards red: ${red.map(redName).join(', ')}`)
  const failedExit = input.runs.find(run => run.exitCode !== 0)?.exitCode
  const exitCode = failedExit ?? (red.length > 0 || coverage.total === 0 ? 1 : 0)
  return { exitCode, lines }
}

/**
 * Prefixes every complete line of one worker's stream, so N parallel shards stay distinguishable. A partial line waits
 * for its newline; `flush` emits it when the shard ends.
 */
export const prefixLines = <E, R>(input: { readonly prefix: string; readonly write: (text: string) => Effect.Effect<void, E, R> }) => {
  let pending = ''
  const emit = (lines: ReadonlyArray<string>) => (lines.length === 0 ? Effect.void : input.write(lines.map(line => `${input.prefix}${line}`).join('\n') + '\n'))
  return {
    write: (text: string) =>
      Effect.suspend(() => {
        pending += text
        const cut = pending.lastIndexOf('\n')
        if (cut === -1) return Effect.void
        const complete = pending.slice(0, cut).split('\n')
        pending = pending.slice(cut + 1)
        return emit(complete)
      }),
    flush: () =>
      Effect.suspend(() => {
        if (pending === '') return Effect.void
        const line = `${input.prefix}${pending}\n`
        pending = ''
        return input.write(line)
      }),
  }
}
