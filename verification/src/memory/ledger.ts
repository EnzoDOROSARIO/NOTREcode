import { Schema } from 'effect'

/**
 * One measured scenario in the committed ledger (`verification/bench/memory/results/ledger.jsonl`). Results are committed here, unlike
 * the other verification runs: the row is keyed by commit and machine, so a later run on the same machine can compare
 * against the last one without a database, and the history says when a regression entered.
 *
 * The metric is `phys_footprint` ("Footprint" in Activity Monitor, "Memory" in the macOS UI): RSS counts mapped binary
 * pages and swings with memory compression on macOS (`plans/rss.md`), while the footprint stayed within ±3 MB at idle.
 * Both are kept, the footprint decides.
 */
const Stats = Schema.Struct({ median: Schema.Number, min: Schema.Number, max: Schema.Number })

export const MemoryEntry = Schema.Struct({
  schema: Schema.Literal(1),
  /** ISO instant of the run. */
  at: Schema.String,
  /** The commit the measured build was built from; a dirty working copy says so with `dirty`. */
  commit: Schema.String,
  dirty: Schema.Boolean,
  version: Schema.String,
  /** `machineKey` of the machine: model, memory, platform and arch, so two laptops never compare. */
  machine: Schema.String,
  cpu: Schema.String,
  node: Schema.String,
  bun: Schema.optionalKey(Schema.String),
  /** 1-minute load average at the end of the run: a shared machine measures higher. */
  load1: Schema.Number,
  scenario: Schema.String,
  /** The runtime variant: the flags the shipped shebang runs, `bun-binary`, or `<harness>@<version>`. */
  variant: Schema.String,
  runs: Schema.Int,
  /** Median/min/max over the samples of every run (one sample per second inside the measured window). */
  footprintMb: Stats,
  rssMb: Stats,
})
export type MemoryEntry = typeof MemoryEntry.Type

/** The machine as the ledger keys it: `Mac16,1-24gb-darwin-arm64`. */
export const machineKey = (options: { readonly model: string; readonly memBytes: number; readonly platform: string; readonly arch: string }) =>
  `${options.model}-${Math.round(options.memBytes / 2 ** 30)}gb-${options.platform}-${options.arch}`

/** How one candidate entry compares: `baseline` is absent when this machine never recorded that key on another commit. */
interface LedgerComparison {
  readonly key: string
  /** The footprint median of the newest other commit on the same machine; absent when this machine has no entry yet. */
  baseline?: number
  readonly current: number
  readonly deltaMb: number
  readonly regressed: boolean
}

const keyOf = (entry: MemoryEntry) => `${entry.machine}|${entry.scenario}|${entry.variant}`

/**
 * Compares the candidate entries against the ledger. A key is `machine|scenario|variant`; its baseline is the newest
 * ledger entry for that key whose commit differs from the candidate's — the last recorded other commit on the same
 * machine, so recording twice at one commit does not vouch for itself.
 *
 * A row regresses when the footprint median grew by more than `minMb` AND by more than `pct` percent of the baseline:
 * the footprint noise measured ±3 MB at idle and ±15 MB mid-turn (`/tmp/mem-compare`), and 10 % keeps a small scenario
 * from failing on noise, which is why the absolute floor is required too.
 */
export const compareLedger = (options: {
  readonly ledger: ReadonlyArray<MemoryEntry>
  readonly candidate: ReadonlyArray<MemoryEntry>
  readonly pct?: number
  readonly minMb?: number
}) => {
  const pct = options.pct ?? 10
  const minMb = options.minMb ?? 5
  const rows: Array<LedgerComparison> = []
  for (const current of options.candidate) {
    const key = keyOf(current)
    const baseline = options.ledger.findLast(candidate => keyOf(candidate) === key && candidate.commit !== current.commit)
    const deltaMb = baseline === undefined ? 0 : current.footprintMb.median - baseline.footprintMb.median
    const regressed = baseline !== undefined && deltaMb > minMb && deltaMb > (baseline.footprintMb.median * pct) / 100
    const row: LedgerComparison = { key, current: current.footprintMb.median, deltaMb, regressed }
    if (baseline !== undefined) row.baseline = baseline.footprintMb.median
    rows.push(row)
  }
  return rows
}
