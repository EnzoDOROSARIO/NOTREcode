import { Schema } from 'effect'
import type { OxlintDiagnostic } from '../oxlint-report/report.ts'

/**
 * Per-key caps for the knip findings (adapted from dshfiles `scripts/lint-ratchet.ts`, same author, MIT): a key may not
 * report more findings than its cap, and a key with no cap has cap 0, so a new workspace or kind starts clean. Caps only
 * go down: `--write` lowers them to the current counts.
 */

const Caps = Schema.Record(Schema.String, Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)))
type Caps = typeof Caps.Type

interface Overrun {
  readonly rule: string
  readonly count: number
  readonly cap: number
}

interface Verdict {
  readonly overruns: ReadonlyArray<Overrun>
  /** Keys now below their cap: `--write` can lower these. */
  readonly slack: ReadonlyArray<Overrun>
  readonly counts: Caps
}

export class KnipCaps {
  static readonly fromJson = Schema.fromJsonString(Caps)

  static countsOf(diagnostics: ReadonlyArray<OxlintDiagnostic>): Caps {
    const counts: Record<string, number> = {}
    for (const diagnostic of diagnostics) counts[diagnostic.code] = (counts[diagnostic.code] ?? 0) + 1
    return counts
  }

  static judge(input: { readonly diagnostics: ReadonlyArray<OxlintDiagnostic>; readonly caps: Caps }): Verdict {
    const counts = KnipCaps.countsOf(input.diagnostics)
    const rules = [...new Set([...Object.keys(counts), ...Object.keys(input.caps)])].toSorted()
    const rows = rules.map(rule => ({ rule, count: counts[rule] ?? 0, cap: input.caps[rule] ?? 0 }))
    return { overruns: rows.filter(row => row.count > row.cap), slack: rows.filter(row => row.count < row.cap), counts }
  }

  /** The caps after a `--write`: each lowered to its current count, never raised, keys at zero dropped. */
  static lowered(input: { readonly caps: Caps; readonly counts: Caps }): Caps {
    const next: Record<string, number> = {}
    for (const rule of Object.keys(input.caps).toSorted()) {
      const cap = Math.min(input.caps[rule] ?? 0, input.counts[rule] ?? 0)
      if (cap > 0) next[rule] = cap
    }
    return next
  }
}
