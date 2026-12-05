import type { Quote, QuoteRange } from './contracts.ts'

/** Two ends closer than this read as one rounded figure: `~42k` instead of `41k–44k`. */
const sameWithin = 1.25

const compactTokens = (value: number) => {
  if (value < 1_000) return String(Math.round(value))
  if (value < 1_000_000) return `${Math.round(value / 1_000)}k`
  return `${(value / 1_000_000).toFixed(1)}M`
}

const dollars = (micros: number) => {
  const value = micros / 1_000_000
  if (value < 0.01) return '<$0.01'
  return value < 10 ? `$${value.toFixed(2)}` : `$${Math.round(value)}`
}

const percent = (value: number) => (value < 1 ? '<1' : String(Math.round(value)))

/** Every figure is an estimate and reads `~`; a `<` bound already says it is not exact. */
const ranged = (range: QuoteRange, format: (value: number) => string) => {
  const low = format(range.low)
  const high = format(range.high)
  if (low === high) return low.startsWith('<') ? low : `~${low}`
  if (range.high <= range.low * sameWithin) return `~${high}`
  return `${low.startsWith('<') ? '' : '~'}${low}–${high.replace(/^\$/, '')}`
}

const costText = (quote: Quote) => (quote.costMicros === null ? '$?' : ranged(quote.costMicros, dollars))

/** The chip's one line: `~42k tok · ~$0.31 · 6 % of claude-1`; an unknown price or share reads `?`, never 0. */
export const chipText = (quote: Quote) => {
  const parts = [`${ranged(quote.tokens, compactTokens)} tok`, costText(quote)]
  if (quote.quota !== null) parts.push(`${quote.quota.share === null ? '?' : ranged(quote.quota.share, percent)} % of ${quote.quota.account}`)
  return `${quote.fanout > 1 ? `×${quote.fanout} ` : ''}${parts.join(' · ')}`
}

/** The tooltip: what the line is made of, so it can be checked, and the Best-of ×3 price beside it. */
export const chipDetail = (quote: Quote, bestOf: Quote | null) => {
  const basis = quote.basis
  const lines = [
    `Next turn on ${quote.model ?? 'the thread model'}: ${compactTokens(basis.promptTokens)} prompt tokens, ${basis.calls.low}–${basis.calls.high} calls, ${compactTokens(basis.outputPerCall.low)}–${compactTokens(basis.outputPerCall.high)} output tokens each${basis.assumed ? ' (assumed: no turn recorded yet)' : ''}.`,
    quote.costMicros === null ? 'No price is known for this model.' : `Cost ${ranged(quote.costMicros, dollars)}.`,
  ]
  if (quote.quota !== null)
    lines.push(
      quote.quota.share === null
        ? `${quote.quota.account}'s ${quote.quota.window} window is at ${Math.round(quote.quota.usedPercent)} %; its share per token is not known yet.`
        : `${quote.quota.account}'s ${quote.quota.window} window is at ${Math.round(quote.quota.usedPercent)} %, ~${quote.quota.projectedPercent} % by its reset at this pace.`,
    )
  for (const budget of quote.budgets) lines.push(`Budget ${budget.id}: up to ${budget.percentAfter} % after this turn.`)
  if (bestOf !== null) lines.push(`Best-of ×${bestOf.fanout}: ${chipText(bestOf)}.`)
  if (quote.warn !== null) lines.push(quote.warn)
  return lines.join('\n')
}
