/**
 * The status line's context chip. The window and cache shares arrive with one decimal (`percentOf` in
 * `plugins/agent-loop/src/context-report.ts`), which costs two columns for a number nobody acts on at that precision:
 * at 80 columns the chip dropped from the footer entirely. A whole percent keeps it there.
 */
export interface ContextChipInput {
  /** Share of the context window in use, in percent. */
  readonly percent: number
  /** Share of this turn's input that came from cache, in percent; null when the provider said nothing. */
  readonly hitPercent: number | null
}

/** A share as the chip spells it: `1.1` → `1%`, `9.6` → `10%`. */
export const formatPercent = (value: number): string => `${Math.round(value)}%`

export const contextChipText = (context: ContextChipInput): string =>
  ` ctx ${formatPercent(context.percent)}${context.hitPercent === null ? '' : ` · cache ${formatPercent(context.hitPercent)}`} `
