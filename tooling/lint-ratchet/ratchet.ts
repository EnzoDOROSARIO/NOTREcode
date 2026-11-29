import { Schema } from 'effect'

/**
 * Per-rule warning caps for `oxlint` (adapted from dshfiles `scripts/lint-ratchet.ts`, same author, MIT). A warning rule
 * may not report more findings than its cap; a rule with no cap has cap 0, so a newly enabled rule or a new warning rule
 * starts clean. Any error fails regardless of caps. Caps only go down: `--write` lowers them to the current counts.
 */

const Diagnostic = Schema.Struct({
  code: Schema.String,
  severity: Schema.String,
  message: Schema.String,
  filename: Schema.String,
  labels: Schema.Array(Schema.Struct({ span: Schema.Struct({ line: Schema.Number }) })),
})
type Diagnostic = typeof Diagnostic.Type

const Report = Schema.Struct({ diagnostics: Schema.Array(Diagnostic) })
const Caps = Schema.Record(Schema.String, Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)))
type Caps = typeof Caps.Type

interface Overrun {
  readonly rule: string
  readonly count: number
  readonly cap: number
}

interface Verdict {
  readonly errors: ReadonlyArray<Diagnostic>
  readonly overruns: ReadonlyArray<Overrun>
  /** Rules now below their cap: `--write` can lower these. */
  readonly slack: ReadonlyArray<Overrun>
  readonly counts: Caps
}

export class LintRatchet {
  static readonly reportFromJson = Schema.fromJsonString(Report)
  static readonly capsFromJson = Schema.fromJsonString(Caps)

  /**
   * The warning counts per rule, the pure half of `judge`. `tooling/lint-changed` counts the same way over the findings
   * of the files a change touched, so both gates agree on what one finding of a rule is.
   */
  static countsOf(diagnostics: ReadonlyArray<Diagnostic>): Caps {
    const counts: Record<string, number> = {}
    for (const diagnostic of diagnostics) {
      if (diagnostic.severity === 'error') continue
      counts[diagnostic.code] = (counts[diagnostic.code] ?? 0) + 1
    }
    return counts
  }

  static judge(input: { readonly diagnostics: ReadonlyArray<Diagnostic>; readonly caps: Caps }): Verdict {
    const errors = input.diagnostics.filter(diagnostic => diagnostic.severity === 'error')
    const counts = LintRatchet.countsOf(input.diagnostics)
    const rules = [...new Set([...Object.keys(counts), ...Object.keys(input.caps)])].toSorted()
    const rows = rules.map(rule => ({ rule, count: counts[rule] ?? 0, cap: input.caps[rule] ?? 0 }))
    return {
      errors,
      overruns: rows.filter(row => row.count > row.cap),
      slack: rows.filter(row => row.count < row.cap),
      counts,
    }
  }

  /** The caps after a `--write`: each lowered to its current count, never raised, rules at zero dropped. */
  static lowered(input: { readonly caps: Caps; readonly counts: Caps }): Caps {
    const next: Record<string, number> = {}
    for (const rule of Object.keys(input.caps).toSorted()) {
      const cap = Math.min(input.caps[rule] ?? 0, input.counts[rule] ?? 0)
      if (cap > 0) next[rule] = cap
    }
    return next
  }

  static findingsOf(input: { readonly diagnostics: ReadonlyArray<Diagnostic>; readonly rule: string }): ReadonlyArray<string> {
    return input.diagnostics
      .filter(diagnostic => diagnostic.code === input.rule)
      .map(diagnostic => `${diagnostic.filename}:${diagnostic.labels[0]?.span.line ?? 0} ${diagnostic.message}`)
  }
}
