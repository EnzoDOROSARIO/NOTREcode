import { type ScreenRow, type ScreenSpec, ScreenSpecs } from '@maocode/cli-plugin/tui'
import { Schema } from 'effect'
import { BestOfBatch, BestOfComparison, bestofCompare, bestofGet, bestofList } from '../contracts.ts'

/**
 * The Best of screen: one task fanned out to N attempts, each in its own thread, so a person can read the evidence side
 * by side. The rows are `bestof.list`'s batches, each with one row per attempt under it; Enter reads the batch
 * (`bestof.get`) and `c` the comparison's ranking (`bestof.compare`).
 *
 * Nothing here decides: the ranking is evidence for the person reading it.
 */

/** The same minute-precision stamp the other screens print, in UTC so a frame is the same on every machine. */
const moment = (at: number): string => new Date(at).toISOString().slice(0, 16).replace('T', ' ')

/** What a row's keys read: which batch it is, the attempt it names (`null` on the batch row) and whether it was cancelled. */
const RowKey = Schema.Struct({
  batch: Schema.String,
  attempt: Schema.NullOr(Schema.Int),
  cancelled: Schema.Boolean,
})

/** The row a fresh installation lists instead of an empty screen names no batch, so no key can act on it. */
const NOTHING = 'no fan-out on this thread yet: `mao best-of start --task "…" --count 2` runs one task in as many workspaces as you ask, and it lands here'

/** What a key on that row says: there is no batch on it to act on yet. */
const NOTHING_TO_ACT_ON = `nothing to act on yet: ${NOTHING}`

const keyOf = (row: ScreenRow) => {
  if (row.key === 'nothing-fanned-out') throw new Error(NOTHING_TO_ACT_ON)
  return ScreenSpecs.decode(RowKey, row.data)
}

const attempts = (count: number) => `${count} attempt${count === 1 ? '' : 's'}`

const state = (cancelled: boolean) => (cancelled ? 'cancelled' : 'open')

/** Every batch newest first, each with one row per attempt under it, or one row naming what starts the first. */
const rows = (output: Schema.Json): ReadonlyArray<ScreenRow> => {
  const batches = ScreenSpecs.decode(Schema.Array(BestOfBatch), output)
  if (batches.length === 0)
    return [{ key: 'nothing-fanned-out', label: '○ no fan-out yet', detail: NOTHING, data: { batch: '', attempt: null, cancelled: false } }]
  return batches.flatMap(batch => {
    const cancelled = batch.cancelledAt !== null
    const section = state(cancelled)
    const batchRow: ScreenRow = {
      key: `batch:${batch.id}`,
      label: `▤ ${batch.task}`,
      detail: `${attempts(batch.candidates.length)} · ${section} · started ${moment(batch.createdAt)}`,
      section,
      data: { batch: batch.id, attempt: null, cancelled },
    }
    const attemptRows = batch.candidates.map((candidate): ScreenRow => ({
      key: `batch:${batch.id}:${candidate.index}`,
      label: `  ${candidate.index + 1}. ${candidate.label}`,
      detail: `${candidate.model ?? 'the batch’s model'} · run ${candidate.runId.slice(0, 8)} · ${candidate.workspace ?? 'no workspace of its own'} · K keeps it`,
      section,
      data: { batch: batch.id, attempt: candidate.index, cancelled },
    }))
    return [batchRow, ...attemptRows]
  })
}

/** One batch as `bestof.get` answers it: the task, its base, and every attempt's thread, run, model and workspace. */
const detailText = (output: Schema.Json): string => {
  const batch = ScreenSpecs.decode(BestOfBatch, output)
  return [
    `${batch.task} · ${batch.id.slice(0, 8)} · ${batch.cancelledAt === null ? 'open' : `cancelled ${moment(batch.cancelledAt)}`}`,
    `started ${moment(batch.createdAt)} on thread ${batch.threadId} · base ${batch.base ?? 'shared: every attempt works in the coordinator’s workspace'}`,
    ...batch.candidates.map(
      candidate =>
        `${candidate.index + 1}. ${candidate.label} · run ${candidate.runId.slice(0, 8)} · ${candidate.model ?? 'the batch’s model'} · ${candidate.workspace ?? 'no workspace of its own'}`,
    ),
    ...(batch.candidates.length === 0 ? ['no attempt was recorded for this batch: start another one with `mao best-of start --task "…"`'] : []),
    'c compares the attempts side by side, and ranks them on the evidence they left',
  ].join('\n')
}

const diffstatText = (diffstat: { readonly files: ReadonlyArray<unknown>; readonly added: number; readonly removed: number; readonly truncated: boolean }) =>
  `${diffstat.files.length} file${diffstat.files.length === 1 ? '' : 's'} +${diffstat.added}/-${diffstat.removed}${diffstat.truncated ? ' (patch cut)' : ''}`

const checksText = (checks: { readonly done: boolean; readonly freshness: string; readonly reason: string } | null) =>
  checks === null ? 'checks not run' : checks.done ? `checks passed (${checks.freshness})` : `checks not passing: ${checks.reason}`

/** The comparison: every attempt's run state, diffstat and checks, then the ranking with the reason behind each step. */
const comparisonText = (output: Schema.Json): string => {
  const comparison = ScreenSpecs.decode(BestOfComparison, output)
  return [
    `${comparison.batch.task} · ${attempts(comparison.candidates.length)} · ranked, nothing decided`,
    ...comparison.candidates.map(
      candidate =>
        `${candidate.index + 1}. ${candidate.label} · ${candidate.state}${candidate.reason === null ? '' : ` (${candidate.reason})`} · ${
          candidate.diffstat === null ? 'no diffstat' : diffstatText(candidate.diffstat)
        } · ${checksText(candidate.checks)}`,
    ),
    ...comparison.ranking.map((entry, at) => `#${at + 1} candidate ${entry.index + 1} · ${entry.why}`),
    comparison.recommended === null
      ? 'nothing is ranked first: no attempt left evidence to rank. Start another batch with `mao best-of start --task "…"`'
      : `candidate ${comparison.recommended + 1} ranks first on that evidence`,
    comparison.note,
  ].join('\n')
}

/** The batches of the open thread, with the two reads a person does on one. */
const bestOfScreen: ScreenSpec = {
  id: 'best-of',
  title: 'Best of',
  slash: 'bestof',
  load: { operation: bestofList.id, input: context => (context.thread === null ? {} : { threadId: context.thread }) },
  rows,
  actions: [
    {
      key: 'return',
      label: 'Open',
      operation: bestofGet.id,
      input: row => ({ batch: keyOf(row).batch }),
      confirm: false,
      after: 'result',
      format: detailText,
    },
    {
      key: 'c',
      label: 'Compare',
      operation: bestofCompare.id,
      input: row => ({ batch: keyOf(row).batch }),
      confirm: false,
      after: 'result',
      format: comparisonText,
    },
  ],
}

/** The `./tui/best-of` module `maocode.tui` declares: the TUI loads it the first time `/bestof` opens. */
export default bestOfScreen
