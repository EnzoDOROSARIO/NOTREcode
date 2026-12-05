import type { Quote, QuoteRange } from './contracts.ts'
import { type CacheRule, type CacheState, type ImageSize, ProviderRules } from './provider-rules.ts'

/** Micro-dollars per million tokens, as `models.list` prices a model. */
export interface QuotePrice {
  readonly inputPerMillion: number
  readonly outputPerMillion: number
  readonly cachedInputPerMillion?: number | undefined
  readonly cacheWritePerMillion?: number | undefined
}

/** The provider cache as the next call finds it: the documented rule and the state the thread's last call left. */
interface QuoteCache {
  readonly rule: CacheRule | null
  readonly state: CacheState
}

/** What compaction would do before the next call (`agent.context`): it runs once the prompt passes `compactAt`. */
interface QuoteCompaction {
  readonly enabled: boolean
  readonly compactAt: number
  /** Tokens of the messages a summary would replace. */
  readonly summarizeTokens: number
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
  /** The model priced, `<provider>/<name>`: its family picks the image formula. */
  readonly model: string | null
  /** The prompt the next model call would send (`agent.context`), in estimated tokens, images not included. */
  readonly contextTokens: number
  /** The images the prompt carries, with their pixel size when the store could read it. */
  readonly images: ReadonlyArray<ImageSize | null>
  /** Images attached to the draft: new to the cache, so never read from it. */
  readonly draftImages?: ReadonlyArray<ImageSize | null> | undefined
  readonly cache: QuoteCache
  readonly compaction: QuoteCompaction | null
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
/** A compaction summary's length: the summarizer is asked for a dense handoff, seldom past a few thousand tokens. */
const summaryOutput: QuoteRange = { low: 1_000, high: 4_000 }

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

/** Input tokens one call pays, split the way the provider bills them. */
interface Split {
  readonly uncached: number
  readonly cached: number
  readonly written: number
}

const micros = (price: QuotePrice, rule: CacheRule | null, split: Split, output: number) => {
  const cachedRate = price.cachedInputPerMillion ?? price.inputPerMillion
  const writeRate = price.cacheWritePerMillion ?? price.inputPerMillion * (rule?.writeMultiplier ?? 1)
  return (split.uncached * price.inputPerMillion + split.cached * cachedRate + split.written * writeRate + output * price.outputPerMillion) / 1_000_000
}

/**
 * How a call's prompt is billed: what the cache serves, and the rest written into it at the write rate where writes cost
 * extra (Anthropic, OpenAI GPT-5.6+), at the plain input rate elsewhere. A prompt under the minimum is never cached.
 */
const splitOf = (rule: CacheRule | null, prompt: number, cached: number): Split => {
  if (rule === null || prompt < rule.minTokens) return { uncached: prompt, cached: 0, written: 0 }
  const served = Math.floor(Math.min(cached, prompt) / rule.blockTokens) * rule.blockTokens
  const rest = prompt - served
  return rule.writeMultiplier > 1 ? { uncached: 0, cached: served, written: rest } : { uncached: rest, cached: served, written: 0 }
}

/**
 * One turn's price: the first call reads what the cache still holds (everything but the draft when warm, nothing when
 * cold) and writes the rest; each later call re-reads the prompt the call before it wrote, and writes that call's output.
 */
const turnMicros = (price: QuotePrice, input: { rule: CacheRule | null; prompt: number; cachedFirst: number; calls: number; output: number }) => {
  const first = micros(price, input.rule, splitOf(input.rule, input.prompt, input.cachedFirst), input.output)
  let total = first
  for (let call = 1; call < input.calls; call += 1) {
    const prompt = input.prompt + call * input.output
    total += micros(price, input.rule, splitOf(input.rule, prompt, prompt - input.output), input.output)
  }
  return total
}

/** The images' tokens: the documented formula for a known size, the provider's bounds for an unknown one. */
const imageTokens = (model: string | null, images: ReadonlyArray<ImageSize | null>): QuoteRange => {
  if (model === null || images.length === 0) return { low: 0, high: 0 }
  const bounds = ProviderRules.imageTokenBounds(model)
  return images.reduce<QuoteRange>(
    (total, size) => {
      const exact = size === null ? null : ProviderRules.imageTokensOf(model, size)
      if (exact !== null) return { low: total.low + exact, high: total.high + exact }
      return { low: total.low + (bounds?.low ?? 0), high: total.high + (bounds?.high ?? 0) }
    },
    { low: 0, high: 0 },
  )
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
  const draft = draftTokens(facts.draftChars)
  const sentImages = imageTokens(facts.model, facts.images)
  const draftImages = imageTokens(facts.model, facts.draftImages ?? [])
  const images = { low: sentImages.low + draftImages.low, high: sentImages.high + draftImages.high }
  const calls = callsPerTurn(facts)
  const output = outputRange(facts)
  const assumed = calls === assumedCalls || output === assumedOutput
  const rule = facts.cache.rule
  /** One end of the turn: its prompt, what the first call finds cached, and the compaction it pays first. */
  const end = (side: 'low' | 'high') => {
    const prompt = facts.contextTokens + draft + images[side]
    const compacts = facts.compaction !== null && facts.compaction.enabled && prompt > facts.compaction.compactAt
    const warm = facts.cache.state === 'warm' || (facts.cache.state === 'unknown' && side === 'low')
    if (!compacts || facts.compaction === null) return { prompt, cachedFirst: warm ? prompt - draft - draftImages[side] : 0, summary: null }
    // The summary replaces the head, so the next call's history is new to the cache: only the frozen prefix could stay.
    const summarized = Math.min(prompt, facts.compaction.summarizeTokens)
    const summary = { input: summarized, output: summaryOutput[side] }
    return { prompt: prompt - summarized + summary.output, cachedFirst: 0, summary }
  }
  const low = end('low')
  const high = end('high')
  const summaryTokens = (side: typeof low) => (side.summary === null ? 0 : side.summary.input + side.summary.output)
  const tokens = round({
    low: fanout * (calls.low * (low.prompt + output.low) + summaryTokens(low)),
    high: fanout * (calls.high * (high.prompt + output.high) + summaryTokens(high)),
  })
  // The summarizer's request carries no cache breakpoint: its input is billed uncached.
  const sideMicros = (price: QuotePrice, side: typeof low, turn: { calls: number; output: number }) =>
    turnMicros(price, { rule, prompt: side.prompt, cachedFirst: side.cachedFirst, ...turn }) +
    (side.summary === null ? 0 : micros(price, null, splitOf(null, side.summary.input, 0), side.summary.output))
  const costRange =
    facts.price === null
      ? null
      : round({
          low: fanout * sideMicros(facts.price, low, { calls: calls.low, output: output.low }),
          high: fanout * sideMicros(facts.price, high, { calls: calls.high, output: output.high }),
        })
  const rate = facts.window === null ? null : percentPerToken(facts.window)
  const share = rate === null ? null : { low: tokens.low * rate, high: tokens.high * rate }
  const reasons: Array<string> = []
  const projected = facts.window === null ? null : projectedEnd(facts.window, share)
  if (facts.window !== null && projected !== null && projected > windowWarnPercent)
    reasons.push(`${facts.window.account}'s ${facts.window.label} window to ~${Math.round(projected)} % by its reset`)
  const budgets = facts.budgets.flatMap(budget => {
    const units = budgetUnits(budget.metric, { tokens, micros: costRange, share })
    if (units === null || budget.limit === 0) return []
    const percentAfter = Math.round(((budget.spent + units) / budget.limit) * 100)
    if (percentAfter >= budgetWarnPercent) reasons.push(`budget ${budget.id} to ${percentAfter} %`)
    return [{ id: budget.id, percentAfter }]
  })
  return {
    fanout,
    tokens,
    costMicros: costRange,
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
    basis: {
      promptTokens: high.prompt,
      calls,
      outputPerCall: output,
      assumed,
      cache: facts.cache.state,
      imageTokens: images,
      compacts: high.summary !== null,
    },
  }
}
