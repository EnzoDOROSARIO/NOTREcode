import { Schema } from 'effect'
import type { BurstRefusal } from './manifest.ts'

/**
 * The tally is how a burst's result is measured instead of remembered: one row per original commit, AS-IS / FIX / DROP
 * with its reason, and the row lands only when the landing queue's own ledger says the line was pushed. Today's
 * [`flash-burst-tally-2026-12-12.md`](https://github.com/astahmer/dshfiles) is the shape this reproduces: the header,
 * the legend, and one table row per slice.
 */

/** What the integrator did with one slice's commit. */
const TallyOutcome = Schema.Literals(['AS-IS', 'FIX', 'DROP'])

/** One original commit and what became of it. */
export const BurstTallyRow = Schema.Struct({
  /** The slice's commit id, or `(new) <id>` for a commit the integrator made instead (a superseding bump). */
  commit: Schema.String,
  title: Schema.String,
  /** The queue bookmark it was queued on; null only for a DROP that never reached a landing line. */
  line: Schema.NullOr(Schema.String),
  outcome: TallyOutcome,
  /** The fix an AS-IS/FIX needed, or why a DROP was dropped: required for both, empty for an AS-IS. */
  notes: Schema.String,
})
export type BurstTallyRow = typeof BurstTallyRow.Type

/** One burst's tally, the versioned input of `TallyWriter.markdownOf`. */
export const BurstTally = Schema.Struct({
  version: Schema.Literal(1),
  title: Schema.String,
  /** `YYYY-MM-DD`, the day the burst ran. */
  date: Schema.String,
  integrator: Schema.String,
  /** One sentence saying what the burst was, printed above the legend. */
  strategy: Schema.String,
  rows: Schema.Array(BurstTallyRow),
})
export type BurstTally = typeof BurstTally.Type

/** The landing queue's entry states (`landq.sh`): an entry's state is its last event. */
export const LedgerState = Schema.Literals(['queued', 'running', 'pushed', 'refused', 'host-failed', 'cancelled'])
export type LedgerState = typeof LedgerState.Type

/** One `ledger.tsv` event: `<seq> <time> <branch> <state> <detail>`, tab separated, append-only. */
export const LedgerEntry = Schema.Struct({
  seq: Schema.Number,
  time: Schema.String,
  line: Schema.String,
  state: LedgerState,
  detail: Schema.String,
})
export type LedgerEntry = typeof LedgerEntry.Type

/** A tally row's landed status, read from the ledger and never inferred. */
export interface TallyStatus {
  readonly state: 'landed' | 'queued' | 'refused' | 'cancelled' | 'host-failed' | 'dropped'
  readonly label: 'landed' | 'queued' | 'refused' | 'cancelled' | 'host-failed' | 'DROP'
  /** The pushed commit id, when the ledger's detail carries one. */
  readonly sha: string | null
}

const pushedSha = /[0-9a-f]{12,40}/u
const tallyDate = /^\d{4}-\d{2}-\d{2}$/u
const rowCommit = /^(?:\(new\) )?[0-9a-f]{7,40}$/u

/** The report's own rules and its one renderer: a row is never more landed than the ledger makes it. */
export class TallyWriter {
  /** Every well-formed event of a `ledger.tsv`, in the order it was appended; a malformed line is not read as an event. */
  static readonly ledgerOf = (text: string): ReadonlyArray<LedgerEntry> =>
    text
      .split('\n')
      .map(line => line.replace(/\r$/u, ''))
      .filter(line => line.trim() !== '')
      .flatMap(line => {
        const [seq, time, entry, state, ...detail] = line.split('\t')
        const number = Number(seq)
        if (seq === undefined || time === undefined || entry === undefined || state === undefined) return []
        if (!Number.isInteger(number) || !Schema.is(LedgerState)(state)) return []
        return [{ seq: number, time, line: entry, state, detail: detail.join('\t') }]
      })

  /** The last event a line left: `pushed` with its commit id, or the state it stopped in; null when it never queued. */
  static readonly stateOf = (input: {
    readonly entries: ReadonlyArray<LedgerEntry>
    readonly line: string
  }): { readonly state: LedgerState; readonly sha: string | null } | null => {
    const events = input.entries.filter(entry => entry.line === input.line)
    const last = events.at(-1)
    if (last === undefined) return null
    return { state: last.state, sha: last.state === 'pushed' ? (pushedSha.exec(last.detail)?.[0] ?? null) : null }
  }

  /** One row's status: landed only on a pushed event; a DROP is dropped whatever the ledger says. */
  static readonly statusOf = (input: { readonly row: BurstTallyRow; readonly entries: ReadonlyArray<LedgerEntry> }): TallyStatus => {
    if (input.row.outcome === 'DROP') return { state: 'dropped', label: 'DROP', sha: null }
    if (input.row.line === null) return { state: 'queued', label: 'queued', sha: null }
    const state = TallyWriter.stateOf({ entries: input.entries, line: input.row.line })
    if (state === null || state.state === 'queued' || state.state === 'running') {
      return { state: 'queued', label: 'queued', sha: null }
    }
    if (state.state === 'pushed') return { state: 'landed', label: 'landed', sha: state.sha }
    return { state: state.state, label: state.state, sha: null }
  }

  /** Why a tally cannot be written, or null: every reason a person reading it would otherwise have to guess. */
  static readonly refusalOf = (tally: BurstTally): BurstRefusal | null => {
    if (!tallyDate.test(tally.date)) {
      return { message: `the tally date ${JSON.stringify(tally.date)} is not YYYY-MM-DD`, hint: 'Write the day the burst ran as `2026-12-12`.' }
    }
    const seen = new Set<string>()
    for (const row of tally.rows) {
      if (!rowCommit.test(row.commit)) {
        return {
          message: `row ${JSON.stringify(row.commit)} is not a commit id`,
          hint: 'Write the slice commit id (`4282841d9867`), or `(new) <id>` for a commit the integrator made instead.',
        }
      }
      if (seen.has(row.commit)) {
        return {
          message: `two rows name the same commit ${row.commit}`,
          hint: 'Keep one row per commit: a superseded slice is a DROP row naming the commit that replaced it in its reason.',
        }
      }
      seen.add(row.commit)
      if (row.notes.trim() === '' && row.outcome === 'FIX') {
        return {
          message: `row ${row.commit} is FIX and FIX needs its reason`,
          hint: 'Say what the integrator fixed (`oxfmt table widths`, `knip: un-export startDev`): an unexplained FIX is a fix nobody can audit.',
        }
      }
      if (row.notes.trim() === '' && row.outcome === 'DROP') {
        return {
          message: `row ${row.commit} is DROP and DROP needs its reason`,
          hint: 'Say why it was not landed (`duplicate of 107bbdb1331f`, `superseded by the 0.1.4 bump`): a DROP without a reason looks like a lost commit.',
        }
      }
      if (row.outcome !== 'DROP' && row.line === null) {
        return {
          message: `row ${row.commit} never reached a landing line`,
          hint: 'Name the queue bookmark it was queued on, or mark it DROP with the reason it did not queue.',
        }
      }
    }
    return null
  }

  /** Today's tally file: a header, the strategy, the legend, and one table row per commit. */
  static readonly markdownOf = (input: { readonly tally: BurstTally; readonly entries: ReadonlyArray<LedgerEntry> }): string => {
    const escape = (value: string) => value.replaceAll('|', '\\|')
    const header = [
      `# ${input.tally.title} — ${input.tally.date} (integrator \`${input.tally.integrator}\`)`,
      '',
      `Strategy: ${input.tally.strategy}`,
      '',
      'Legend: AS-IS = landed with only the integrator’s own conflict take; FIX = landed after a real fix (noted); DROP = not landed (why).',
      'Line = the queue bookmark. A row reads `queued` until the landing ledger says the line was pushed.',
      '',
      `| Commit (orig) | Title | Line | Outcome | Notes |`,
      '| --- | --- | --- | --- | --- |',
    ]
    const rows = input.tally.rows.map(row => {
      const status = TallyWriter.statusOf({ row, entries: input.entries })
      const outcome = status.label === 'DROP' ? 'DROP' : `${status.label} · ${row.outcome}`
      return `| ${row.commit} | ${escape(row.title)} | ${row.line ?? '—'} | ${outcome} | ${escape(row.notes)} |`
    })
    return [...header, ...rows, ''].join('\n')
  }
}
