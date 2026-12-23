import { Effect, Option, Schema } from 'effect'

/**
 * One record per landing gate: what the gate ran, why, where and for how long. The lander appends one line to its
 * `gates.jsonl` after every gate (`gates-main.ts record`), the same parser backfills the older gates from the `VERDICT`
 * lines of `land-queue.log`, and `landq.sh stats` reads the file. The owner's ask (2026-12-07): know what each landing
 * needed so it can be improved, and see at once when one is off.
 */

/** The gate's tasks, in the order the verdict prints their seconds. */
const gateTasks = ['install', 'typecheck', 'lint', 'fmt', 'regen', 'map', 'features', 'tests', 'system'] as const

const Shard = Schema.Struct({
  host: Schema.String,
  workers: Schema.Number,
  files: Schema.Number,
  installSeconds: Schema.Number,
  runSeconds: Schema.Number,
})
type Shard = typeof Shard.Type

const Slow = Schema.Struct({ ratio: Schema.Number, medianSeconds: Schema.Number })
type Slow = typeof Slow.Type

/**
 * F1: one test the gate accepted although it failed, because the rerun of its own configuration passed it (or a
 * quarantine entry covers the exact signature). It is recorded apart from `passed`: a waived flake is a known doubt, and
 * the escaped-regression metric counts the line if that signature later causes a revert.
 */
const Waiver = Schema.Struct({
  test: Schema.String,
  /** `plugins/integration-queue/src/flake-signature.ts`'s `FlakeSignature.id`. */
  signature: Schema.String,
  evidence: Schema.Literals(['rerun-passed', 'quarantined']),
})
type Waiver = typeof Waiver.Type

/** `repro`: the commit and the command that reproduce the red step on a checkout of it (2026-12-08). */
const Repro = Schema.Struct({ sha: Schema.String, run: Schema.String })
type Repro = typeof Repro.Type

export const GateRecord = Schema.Struct({
  v: Schema.Literal(1),
  /** Local time the gate finished (`YYYY-MM-DD HH:MM:SS`, the lander's clock). */
  at: Schema.String,
  source: Schema.Literals(['lander', 'backfill']),
  /** The landing lines the gate covered: one gate per batch. */
  lines: Schema.Array(Schema.String),
  verdict: Schema.String,
  sha: Schema.NullOr(Schema.String),
  gateSeconds: Schema.Number,
  tasks: Schema.Record(Schema.String, Schema.Number),
  mode: Schema.Literals(['selected', 'full', 'nothing']),
  /** Why the whole unit project ran (`toolchain`, `added`, …), with the paths that decided it. */
  reason: Schema.NullOr(Schema.String),
  reasonPaths: Schema.Array(Schema.String),
  selectedFiles: Schema.NullOr(Schema.Number),
  /** What the selection added beyond the record (`table-readers`, `traced-readers`, `package-fallback`, …). */
  added: Schema.Array(Schema.String),
  /** Changed paths no trace or record could answer, answered with their owning package's tests. */
  fallbacks: Schema.Array(Schema.String),
  shards: Schema.Array(Shard),
  shardSeconds: Schema.NullOr(Schema.Number),
  cacheHits: Schema.Number,
  flaky: Schema.Number,
  /** The failed tests F1 waived, with their signatures; absent on records written before F1 (2026-12-14). */
  waived: Schema.Array(Waiver).pipe(Schema.withDecodingDefaultKey(Effect.succeed<ReadonlyArray<Waiver>>([]))),
  newReds: Schema.Number,
  rerunOn: Schema.NullOr(Schema.String),
  failGate: Schema.NullOr(Schema.String),
  /** Set when the gate took over 1.5 times the 7-day median of gates in the same mode. */
  slow: Schema.NullOr(Slow),
  /**
   * The refused step a helper reruns on a checkout of this commit: the staged sha and one command that installs first.
   * Printed on the verdict line as `repro=<sha> <command>`, so the two are the same fact.
   */
  repro: Schema.NullOr(Repro),
  /** The last 40 lines of the failing step's log (ANSI stripped, 200 columns), kept with the record (land's `land logs`). */
  tail: Schema.NullOr(Schema.String),
})
export type GateRecord = typeof GateRecord.Type

const GateLine = Schema.fromJsonString(GateRecord)

const minutes = (text: string | undefined) => {
  const match = /^(\d+)m(\d+)s$/u.exec(text ?? '')
  return match === null ? undefined : Number(match[1]) * 60 + Number(match[2])
}

/** The text inside the parenthesis that opens at `open`, nested parentheses included. */
const balanced = (text: string, open: number) => {
  let depth = 0
  for (let index = open; index < text.length; index++) {
    if (text[index] === '(') depth++
    if (text[index] === ')') depth--
    if (depth === 0) return text.slice(open + 1, index)
  }
  return text.slice(open + 1)
}

/** `sharded 3m35s: m1 4w 1117f i0s 3m31s; emi 8w 591f i5s 3m01s; cachyos skipped (…)` → its shards. */
const parseShards = (note: string) => {
  const shards: Array<Shard> = []
  for (const match of note.matchAll(/(?:^|[:;] )([\w.-]+) (\d+)w (\d+)f i(\d+)s (\d+m\d+s)/gu)) {
    shards.push({
      host: match[1] ?? '',
      workers: Number(match[2]),
      files: Number(match[3]),
      installSeconds: Number(match[4]),
      runSeconds: minutes(match[5]) ?? 0,
    })
  }
  return { shards, seconds: minutes(/sharded (\d+m\d+s)/u.exec(note)?.[1]) ?? null }
}

/** What the `unit …` part of a verdict says the tests gate ran. */
const parseUnit = (note: string) => {
  const sharded = parseShards(note)
  const none = { reason: null, reasonPaths: [], selectedFiles: null, added: [], shards: sharded.shards, shardSeconds: sharded.seconds }
  if (note.startsWith('FULL')) {
    const open = note.indexOf('(')
    const refused = open === -1 ? '' : balanced(note, open)
    const [reason = 'unknown', paths = ''] = refused.split(/ (.*)/su)
    return { ...none, mode: 'full' as const, reason, reasonPaths: paths === '' ? [] : paths.split(',') }
  }
  const selected = /^selected (\d+)(?: \(([^)]*)\))?/u.exec(note)
  if (selected === null) return { ...none, mode: 'nothing' as const }
  const files = Number(selected[1])
  const added = (selected[2] ?? '').split('+').filter(item => item !== '' && item !== 'record')
  return { ...none, mode: files === 0 ? ('nothing' as const) : ('selected' as const), selectedFiles: files, added }
}

/**
 * The waivers a verdict line carries (F1): the gate shell appends `waived=<signature>|<test id>` for each failed test its
 * same-configuration rerun accepted, separated by `;;`, so one test id (spaces and all) stays one token. Nothing is
 * appended when every check passed, so a line written before F1 reads as no waiver.
 */
const parseWaived = (line: string): ReadonlyArray<Waiver> =>
  line.split(';;').flatMap(part => {
    const match = /\bwaived=([0-9a-f]{8})\|(.+?)\s*$/u.exec(part)
    return match === null ? [] : [{ test: (match[2] ?? '').trim(), signature: match[1] ?? '', evidence: 'rerun-passed' as const }]
  })

/**
 * One `VERDICT agent-imp-<line> <KIND> … gate 3m56s (install 0 typecheck 31 … system 29 s; cache hits 0; unit …)…` line
 * as a record, or `none` for a verdict that carries no gate (a conflict, an older format).
 */
const parseVerdict = (input: { readonly line: string; readonly at: string; readonly source: GateRecord['source'] }): Option.Option<GateRecord> => {
  const head = /^VERDICT agent-imp-(\S+) (\S+)/u.exec(input.line)
  const gate = /gate (\d+m\d+s) \(/u.exec(input.line)
  if (head === null || gate === null) return Option.none()
  const body = balanced(input.line, gate.index + gate[0].length - 1)
  const tail = input.line.slice(gate.index + gate[0].length + body.length)
  const tasks: Record<string, number> = {}
  for (const task of gateTasks) {
    const seconds = new RegExp(`(?:^| )${task} (\\d+)(?= )`, 'u').exec(body)?.[1]
    if (seconds !== undefined) tasks[task] = Number(seconds)
  }
  const unitAt = body.indexOf('; unit ')
  const unit = parseUnit(unitAt === -1 ? '' : body.slice(unitAt + '; unit '.length).replace(/; budgets set once.*$/u, ''))
  const pushed = /\(git batch of \d+\) ([0-9a-f]{7,40}) gate/u.exec(input.line)?.[1]
  const failGate = /\bgate=(\w+)/u.exec(input.line)?.[1]
  const flaky = Number(/FLAKY (\d+) passed alone/u.exec(tail)?.[1] ?? /\bflaky=(\d+)/u.exec(input.line)?.[1] ?? 0)
  const rerunOn = /passed alone on ([\w,.-]+)/u.exec(tail)?.[1] ?? /reran alone on ([\w,.-]+)/u.exec(input.line)?.[1]
  // `repro=<sha> <command>` ends the line, so the command is everything after the sha (a repro a helper can paste).
  const repro = /\brepro=([0-9a-f]{7,40}) (.+)$/u.exec(input.line)
  return Option.some({
    v: 1,
    at: input.at,
    source: input.source,
    lines: [head[1] ?? ''],
    verdict: head[2] ?? '',
    sha: pushed ?? null,
    gateSeconds: minutes(gate[1]) ?? 0,
    tasks,
    ...unit,
    cacheHits: Number(/(?:cache hits|; reused) (\d+)/u.exec(body)?.[1] ?? 0),
    flaky,
    waived: parseWaived(input.line),
    newReds: Number(/\bnew=(\d+)/u.exec(input.line)?.[1] ?? 0),
    rerunOn: rerunOn ?? null,
    failGate: failGate ?? null,
    fallbacks: [],
    slow: null,
    repro: repro === null ? null : { sha: repro[1] ?? '', run: (repro[2] ?? '').trim() },
    tail: null,
  })
}

/**
 * Every gate in a `land-queue.log`: a `=== <date> <time> git-batch …` header stamps the verdicts below it, and the
 * verdicts of one batch (same gate time and commit) fold into one record that names every line.
 */
const backfill = (log: string): ReadonlyArray<GateRecord> => {
  const records: Array<GateRecord> = []
  let at = ''
  let previousKey = ''
  for (const line of log.split('\n')) {
    const stamp = /^=== (\d{4}-\d\d-\d\d \d\d:\d\d:\d\d) /u.exec(line)
    if (stamp !== null) {
      at = stamp[1] ?? ''
      previousKey = ''
      continue
    }
    if (!line.startsWith('VERDICT ') || at === '') continue
    const parsed = parseVerdict({ line, at, source: 'backfill' })
    if (Option.isNone(parsed)) continue
    const key = `${parsed.value.verdict} ${parsed.value.sha ?? ''} ${String(parsed.value.gateSeconds)}`
    const last = records.at(-1)
    if (last !== undefined && key === previousKey && parsed.value.verdict === 'PUSHED') {
      records[records.length - 1] = { ...last, lines: [...last.lines, ...parsed.value.lines] }
      continue
    }
    previousKey = key
    records.push(parsed.value)
  }
  return records
}

/** The records of a `gates.jsonl` text; a line that does not decode is skipped, never fatal. */
const readRecords = (text: string): ReadonlyArray<GateRecord> =>
  text
    .split('\n')
    .filter(line => line.trim() !== '')
    .flatMap(line => Option.toArray(Schema.decodeUnknownOption(GateLine)(line)))

const encodeRecord = (record: GateRecord) => JSON.stringify(record)

const epoch = (at: string) => Date.parse(at.replace(' ', 'T'))

/** Nearest-rank percentile; `undefined` for no samples. */
const percentile = (values: ReadonlyArray<number>, rank: number) => {
  if (values.length === 0) return undefined
  const sorted = [...values].sort((left, right) => left - right)
  return sorted[Math.min(sorted.length - 1, Math.max(0, Math.ceil((rank / 100) * sorted.length) - 1))]
}

const day = 24 * 60 * 60 * 1000

/**
 * `slow` for a gate that took over 1.5 times the median of the previous seven days' gates in the same mode, with at
 * least five of them to compare against: a full run and a selection are different budgets.
 */
const slowness = (input: { readonly record: GateRecord; readonly history: ReadonlyArray<GateRecord> }): Slow | null => {
  const at = epoch(input.record.at)
  const peers = input.history.filter(
    other => other.mode === input.record.mode && epoch(other.at) < at && at - epoch(other.at) <= 7 * day && other.gateSeconds > 0,
  )
  const median = percentile(
    peers.map(other => other.gateSeconds),
    50,
  )
  if (median === undefined || peers.length < 5 || input.record.gateSeconds <= 1.5 * median) return null
  return { ratio: Math.round((input.record.gateSeconds / median) * 10) / 10, medianSeconds: median }
}

const clock = (seconds: number | undefined) =>
  seconds === undefined ? '—' : `${String(Math.floor(seconds / 60))}m${String(Math.round(seconds % 60)).padStart(2, '0')}s`

/** The words a `SLOW` verdict carries. */
const slowNote = (slow: Slow) => `SLOW ${String(slow.ratio)}x the 7-day median gate (${clock(slow.medianSeconds)})`

interface TaskStats {
  readonly task: string
  readonly p50: number | undefined
  readonly p90: number | undefined
  readonly recent: number | undefined
  readonly ratio: number | undefined
}

interface GateStats {
  readonly gates: number
  readonly from: string | undefined
  readonly to: string | undefined
  readonly gate: { readonly p50: number | undefined; readonly p90: number | undefined }
  readonly modes: Record<string, number>
  readonly fullRate: number
  readonly reasons: ReadonlyArray<{ readonly reason: string; readonly count: number }>
  readonly paths: ReadonlyArray<{ readonly path: string; readonly count: number }>
  readonly tasks: ReadonlyArray<TaskStats>
  readonly slow: ReadonlyArray<{ readonly at: string; readonly lines: ReadonlyArray<string>; readonly gateSeconds: number; readonly ratio: number }>
}

const counted = (items: ReadonlyArray<string>) => {
  const counts = new Map<string, number>()
  for (const item of items) counts.set(item, (counts.get(item) ?? 0) + 1)
  return [...counts].sort((left, right) => right[1] - left[1] || left[0].localeCompare(right[0]))
}

/**
 * p50/p90 of the gate and of each task over the last `days` before `now`, the full-run rate, the reasons and paths that
 * forced it, and per task the median of its last ten gates against the window's median (`ratio`, a regression above
 * 1.3). `slow` lists the gates the verdict flagged, or would have, against the seven days before each.
 */
const stats = (input: { readonly records: ReadonlyArray<GateRecord>; readonly now: number; readonly days: number }): GateStats => {
  const window = input.records.filter(record => input.now - epoch(record.at) <= input.days * day && epoch(record.at) <= input.now)
  const full = window.filter(record => record.mode === 'full')
  const recent = window.slice(-10)
  return {
    gates: window.length,
    from: window[0]?.at,
    to: window.at(-1)?.at,
    gate: {
      p50: percentile(
        window.map(record => record.gateSeconds),
        50,
      ),
      p90: percentile(
        window.map(record => record.gateSeconds),
        90,
      ),
    },
    modes: Object.fromEntries(counted(window.map(record => record.mode))),
    fullRate: window.length === 0 ? 0 : full.length / window.length,
    reasons: counted(full.map(record => record.reason ?? 'unknown')).map(([reason, count]) => ({ reason, count })),
    paths: counted(full.flatMap(record => (record.reasonPaths ?? []).slice(0, 3)))
      .slice(0, 10)
      .map(([path, count]) => ({ path, count })),
    tasks: gateTasks
      .map(task => {
        const all = window.flatMap(record => Option.toArray(Option.fromUndefinedOr(record.tasks[task])))
        const last = recent.flatMap(record => Option.toArray(Option.fromUndefinedOr(record.tasks[task])))
        const p50 = percentile(all, 50)
        const latest = percentile(last, 50)
        return {
          task,
          p50,
          p90: percentile(all, 90),
          recent: latest,
          ratio: p50 === undefined || latest === undefined || p50 === 0 ? undefined : Math.round((latest / p50) * 10) / 10,
        }
      })
      .sort((left, right) => (right.p90 ?? 0) - (left.p90 ?? 0)),
    slow: window.flatMap(record => {
      const slow = record.slow ?? slowness({ record, history: input.records })
      return slow === null ? [] : [{ at: record.at, lines: record.lines, gateSeconds: record.gateSeconds, ratio: slow.ratio }]
    }),
  }
}

/** What `landq.sh stats` prints. */
const formatStats = (summary: GateStats, days: number) => {
  const percent = Math.round(summary.fullRate * 100)
  const lines = [
    `gates: ${String(summary.gates)} in the last ${String(days)} days (${summary.from ?? '—'} .. ${summary.to ?? '—'})`,
    `gate:  p50 ${clock(summary.gate.p50)}  p90 ${clock(summary.gate.p90)}`,
    `modes: ${Object.entries(summary.modes)
      .map(([mode, count]) => `${mode} ${String(count)}`)
      .join(', ')}; whole unit project ${String(percent)}%`,
    `full because: ${summary.reasons.map(item => `${item.reason} ${String(item.count)}`).join(', ') || '—'}`,
    ...(summary.paths.length === 0 ? [] : ['top paths that forced it:', ...summary.paths.map(item => `  ${String(item.count).padStart(3)}  ${item.path}`)]),
    'task       p50     p90     last 10  vs window',
    ...summary.tasks.map(
      task =>
        `${task.task.padEnd(10)} ${clock(task.p50).padEnd(7)} ${clock(task.p90).padEnd(7)} ${clock(task.recent).padEnd(8)} ${
          task.ratio === undefined ? '—' : `${String(task.ratio)}x${task.ratio > 1.3 ? '  REGRESSION' : ''}`
        }`,
    ),
    ...(summary.slow.length === 0
      ? ['slow gates (>1.5x the 7-day median): none']
      : [
          'slow gates (>1.5x the 7-day median):',
          ...summary.slow.map(item => `  ${item.at}  ${clock(item.gateSeconds)}  ${String(item.ratio)}x  ${item.lines.join(',')}`),
        ]),
  ]
  return lines.join('\n')
}

/** The gate store's readers and writers, for `gates-main.ts` and its test. */
export class Gates {
  static readonly parseVerdict = parseVerdict
  static readonly backfill = backfill
  static readonly readRecords = readRecords
  static readonly encodeRecord = encodeRecord
  static readonly percentile = percentile
  static readonly slowness = slowness
  static readonly slowNote = slowNote
  static readonly stats = stats
  static readonly formatStats = formatStats
}
