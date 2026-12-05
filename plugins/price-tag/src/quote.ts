import type { Quote, QuoteRange } from './contracts.ts'

/** Micro-dollars per million tokens, as `models.list` prices a model. */
export interface QuotePrice {
  readonly inputPerMillion: number
  readonly outputPerMillion: number
  readonly cachedInputPerMillion?: number | undefined
}

/** One quota window, as ai-accounts last read it, with what this installation recorded on the account since it opened. */
export interface QuoteWindow {
  readonly account: string
  readonly label: string
  readonly usedPercent: number
  /** Tokens recorded on the account since the window opened; `null` when the window's start is unknown. */
  readonly tokensInWindow: number | null
  /** How much of the window has gone by, 0 to 1; `null` when its start or length is unknown. */
  readonly elapsed: number | null
}

/** One budget the thread counts against, in its own metric. */
export interface QuoteBudget {
  readonly id: string
  readonly metric: string
  readonly spent: number
  readonly limit: number
}

/** What the estimate is made of: every figure read from another operation, or `null` when nothing answered. */
export interface QuoteFacts {
  /** The prompt the next model call would send (`agent.context`), in estimated tokens. */
  readonly contextTokens: number
  /** The frozen prefix the provider cache serves, counted cached only when the thread already hit the cache. */
  readonly cachedPrefixTokens: number
  /** Characters typed in the composer and not sent yet. */
  readonly draftChars: number
  /** Turns and model calls the thread ran so far (`usage.thread`). */
  readonly turns: number | null
  readonly calls: number
  /** Output tokens per model call, one figure per recorded hour of this thread (`usage.report`). */
  readonly outputPerCall: ReadonlyArray<number>
  readonly price: QuotePrice | null
  readonly window: QuoteWindow | null
  readonly budgets: ReadonlyArray<QuoteBudget>
  readonly fanout: number
}

/** Without any recorded turn, a turn is assumed to take one to three calls of 200 to 2,000 output tokens each. */
export const assumedCalls: QuoteRange = { low: 1, high: 3 }
export const assumedOutput: QuoteRange = { low: 200, high: 2_000 }

/** Where a quota window may end, or a budget's mark, past which Send asks once (the owner's thresholds). */
const windowWarnPercent = 100
const budgetWarnPercent = 80
/** The pace is not read off the window's first tenth: a few minutes in, one call would project far past its end. */
const paceFrom = 0.1

const draftTokens = (chars: number) => Math.ceil(chars / 4)

const callsPerTurn = (facts: QuoteFacts): QuoteRange => {
  if (facts.turns === null || facts.turns === 0 || facts.calls === 0) return assumedCalls
  return { low: 1, high: Math.max(1, Math.round(facts.calls / facts.turns)) }
}

const outputRange = (facts: QuoteFacts): QuoteRange => {
  const seen = facts.outputPerCall.filter(value => value > 0)
  if (seen.length === 0) return assumedOutput
  return { low: Math.min(...seen), high: Math.max(...seen) }
}

/**
 * One turn's price for a number of calls: the first call reads the cached prefix and pays the rest of the prompt; each
 * later call re-sends the prompt, which the provider then serves from its cache.
 */
const turnMicros = (price: QuotePrice, input: { prompt: number; cachedFirst: number; calls: number; output: number }) => {
  const cachedRate = price.cachedInputPerMillion ?? price.inputPerMillion
  const firstUncached = Math.max(0, input.prompt - input.cachedFirst)
  const cached = input.cachedFirst + (input.calls - 1) * input.prompt
  return (firstUncached * price.inputPerMillion + cached * cachedRate + input.calls * input.output * price.outputPerMillion) / 1_000_000
}

/** A window's share per token, calibrated on what the window already took: `null` until it took something. */
const percentPerToken = (window: QuoteWindow) =>
  window.tokensInWindow === null || window.tokensInWindow === 0 || window.usedPercent === 0 ? null : window.usedPercent / window.tokensInWindow

const budgetUnits = (metric: string, input: { tokens: QuoteRange; micros: QuoteRange | null; share: QuoteRange | null }) => {
  if (metric === 'tokens') return input.tokens.high
  if (metric === 'costMicros') return input.micros?.high ?? null
  if (metric === 'calls') return null
  if (metric === 'quotaPercent') return input.share?.high ?? null
  return null
}

const round = (range: QuoteRange): QuoteRange => ({ low: Math.round(range.low), high: Math.round(range.high) })

/** Where the window ends at the pace it was used so far, with this turn on top (Claude's and Codex's usage pages warn the same way). */
const projectedEnd = (window: QuoteWindow, share: QuoteRange | null) =>
  (window.elapsed === null ? window.usedPercent : window.usedPercent / Math.max(window.elapsed, paceFrom)) + (share?.high ?? 0)

/**
 * The price of the next turn as ranges: the prompt now plus the draft, times the calls a turn of this thread took,
 * plus the output those calls wrote; priced by the model, as a share of the account's window calibrated on what the
 * window already took, and against every budget the thread counts on. Pure: every figure comes from `facts`.
 */
export const quoteTurn = (facts: QuoteFacts): Omit<Quote, 'model' | 'account'> => {
  const fanout = Math.max(1, Math.floor(facts.fanout))
  const prompt = facts.contextTokens + draftTokens(facts.draftChars)
  const calls = callsPerTurn(facts)
  const output = outputRange(facts)
  const assumed = calls === assumedCalls || output === assumedOutput
  const tokens = round({ low: fanout * calls.low * (prompt + output.low), high: fanout * calls.high * (prompt + output.high) })
  const cachedFirst = Math.min(facts.cachedPrefixTokens, prompt)
  const micros =
    facts.price === null
      ? null
      : round({
          low: fanout * turnMicros(facts.price, { prompt, cachedFirst, calls: calls.low, output: output.low }),
          high: fanout * turnMicros(facts.price, { prompt, cachedFirst, calls: calls.high, output: output.high }),
        })
  const rate = facts.window === null ? null : percentPerToken(facts.window)
  const share = rate === null ? null : { low: tokens.low * rate, high: tokens.high * rate }
  const reasons: Array<string> = []
  const projected = facts.window === null ? null : projectedEnd(facts.window, share)
  if (facts.window !== null && projected !== null && projected > windowWarnPercent)
    reasons.push(`${facts.window.account}'s ${facts.window.label} window to ~${Math.round(projected)} % by its reset`)
  const budgets = facts.budgets.flatMap(budget => {
    const units = budgetUnits(budget.metric, { tokens, micros, share })
    if (units === null || budget.limit === 0) return []
    const percentAfter = Math.round(((budget.spent + units) / budget.limit) * 100)
    if (percentAfter >= budgetWarnPercent) reasons.push(`budget ${budget.id} to ${percentAfter} %`)
    return [{ id: budget.id, percentAfter }]
  })
  return {
    fanout,
    tokens,
    costMicros: micros,
    quota:
      facts.window === null
        ? null
        : {
            account: facts.window.account,
            window: facts.window.label,
            usedPercent: facts.window.usedPercent,
            share: share === null ? null : { low: Math.round(share.low * 10) / 10, high: Math.round(share.high * 10) / 10 },
            projectedPercent: Math.round(projected ?? 0),
          },
    budgets,
    warn: reasons.length === 0 ? null : `This turn could take ${reasons.join(' and ')}.`,
    basis: { promptTokens: prompt, calls, outputPerCall: output, assumed },
  }
}
