import type { UsageEntry } from '@notrecode/runtime-contracts/usage'
import type { UsageBucket, UsageDashboard, UsageDashboardQuery, UsageDimension, UsageGrain, UsageShare, UsageTotals } from './usage-contracts.ts'

/**
 * `usage.dashboard`'s fold: one pass over the calls of the window and the one before it, so the memory and the SQL
 * store answer the same figures by construction (one concern, one implementation). Pure: the store reads the rows.
 */

/** The most bars one chart draws: a year of days. A finer grain over a longer window is drawn one grain coarser. */
const maxBuckets = 366

/** The most series one chart names; the other keys add up under `Other`, as OpenAI's usage chart does. */
const maxSeries = 6

const hour = 3_600_000
const day = 86_400_000

const coarser = { hour: 'day', day: 'week', week: 'month', month: undefined } as const satisfies Readonly<Record<UsageGrain, UsageGrain | undefined>>

/** The start of the grain that holds `at`, on the reader's clock (`offset` milliseconds ahead of UTC). */
const startOf = (grain: UsageGrain, at: number, offset: number): number => {
  const local = at + offset
  switch (grain) {
    case 'hour':
      return Math.floor(local / hour) * hour - offset
    case 'day':
      return Math.floor(local / day) * day - offset
    case 'week': {
      // 1970-01-01 was a Thursday: three days past a Monday.
      const days = Math.floor(local / day)
      return (days - ((days + 3) % 7)) * day - offset
    }
    case 'month': {
      const date = new Date(local)
      return Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), 1) - offset
    }
  }
}

const nextOf = (grain: UsageGrain, start: number, offset: number): number => {
  if (grain === 'hour') return start + hour
  if (grain === 'day') return start + day
  if (grain === 'week') return start + 7 * day
  const date = new Date(start + offset)
  return Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + 1, 1) - offset
}

/** Every grain start from the one holding `from` to the last one before `to`, at most `limit + 1` of them. */
const startsOf = (options: { readonly grain: UsageGrain; readonly from: number; readonly to: number; readonly offset: number; readonly limit: number }) => {
  const starts: Array<number> = []
  for (let start = startOf(options.grain, options.from, options.offset); start < options.to && starts.length <= options.limit;) {
    starts.push(start)
    start = nextOf(options.grain, start, options.offset)
  }
  return starts
}

/** The finest grain at or above the one asked for that draws the window in at most `maxBuckets` bars. */
const grainFor = (asked: UsageGrain, from: number, to: number, offset: number): UsageGrain => {
  const fits = startsOf({ grain: asked, from, to, offset, limit: maxBuckets }).length <= maxBuckets
  const next = coarser[asked]
  return fits || next === undefined ? asked : grainFor(next, from, to, offset)
}

const tokensOf = (entry: UsageEntry) => entry.inputTokens + entry.outputTokens

const keyOf = (entry: UsageEntry, dimension: UsageDimension): string | null => {
  switch (dimension) {
    case 'model':
      return entry.model
    case 'provider':
      return entry.provider
    case 'account':
      return entry.account
    case 'project':
      return entry.project
    case 'purpose':
      return entry.purpose ?? 'other'
  }
}

const emptyTotals = (): UsageTotals => ({
  requests: 0,
  failures: 0,
  threads: 0,
  inputTokens: 0,
  cachedTokens: 0,
  cacheWriteTokens: 0,
  outputTokens: 0,
  costMicros: 0,
  estimatedCalls: 0,
})

/** A running total: the counts, and the thread ids behind `threads`. */
class Tally {
  totals = emptyTotals()
  readonly threadIds = new Set<string>()
  add(entry: UsageEntry) {
    const totals = this.totals
    this.totals = {
      requests: totals.requests + 1,
      failures: totals.failures + (entry.outcome === 'failed' ? 1 : 0),
      threads: totals.threads,
      inputTokens: totals.inputTokens + entry.inputTokens,
      cachedTokens: totals.cachedTokens + entry.cachedTokens,
      cacheWriteTokens: totals.cacheWriteTokens + entry.cacheWriteTokens,
      outputTokens: totals.outputTokens + entry.outputTokens,
      costMicros: totals.costMicros + entry.costMicros,
      estimatedCalls: totals.estimatedCalls + (entry.measured ? 0 : 1),
    }
    if (entry.thread !== undefined) this.threadIds.add(entry.thread)
  }
  result(): UsageTotals {
    return { ...this.totals, threads: this.threadIds.size }
  }
}

const tallyOf = (entries: Iterable<UsageEntry>) => {
  const tally = new Tally()
  for (const entry of entries) tally.add(entry)
  return tally.result()
}

/** Costliest first; equal costs by requests, then by key, so the order never depends on the store's row order. */
const byCost = <A extends { readonly key: string | null; readonly costMicros: number; readonly requests: number }>(left: A, right: A) =>
  right.costMicros - left.costMicros || right.requests - left.requests || String(left.key).localeCompare(String(right.key))

const sharesOf = (entries: ReadonlyArray<UsageEntry>, dimension: UsageDimension): ReadonlyArray<UsageShare> => {
  const shares = new Map<string | null, UsageShare>()
  for (const entry of entries) {
    const key = keyOf(entry, dimension)
    const share = shares.get(key) ?? { key, requests: 0, tokens: 0, costMicros: 0 }
    shares.set(key, { key, requests: share.requests + 1, tokens: share.tokens + tokensOf(entry), costMicros: share.costMicros + entry.costMicros })
  }
  return [...shares.values()].toSorted(byCost)
}

/** Nearest rank: the p90 of ten values is the ninth. `null` when nothing was measured. */
const percentile = (values: ReadonlyArray<number>, p: number): number | null => {
  if (values.length === 0) return null
  const sorted = values.toSorted((left, right) => left - right)
  return sorted[Math.max(0, Math.ceil(p * sorted.length) - 1)] ?? null
}

const bucketOf = (options: {
  readonly start: number
  readonly entries: ReadonlyArray<UsageEntry>
  readonly group: UsageDimension
  readonly series: ReadonlyArray<string | null>
  readonly other: boolean
}): UsageBucket => {
  const amounts = options.series.map(() => ({ requests: 0, tokens: 0, costMicros: 0 }))
  const rest = { requests: 0, tokens: 0, costMicros: 0 }
  const ttft: Array<number> = []
  const durations: Array<number> = []
  let cachedTokens = 0
  let cacheWriteTokens = 0
  let inputTokens = 0
  let outputTokens = 0
  let failures = 0
  for (const entry of options.entries) {
    const index = options.series.indexOf(keyOf(entry, options.group))
    const amount = amounts[index] ?? rest
    amount.requests += 1
    amount.tokens += tokensOf(entry)
    amount.costMicros += entry.costMicros
    inputTokens += entry.inputTokens
    cachedTokens += entry.cachedTokens
    cacheWriteTokens += entry.cacheWriteTokens
    outputTokens += entry.outputTokens
    if (entry.outcome === 'failed') failures += 1
    if (entry.outcome !== 'succeeded') continue
    if (entry.ttftMs !== null) ttft.push(entry.ttftMs)
    if (entry.durationMs !== null) durations.push(entry.durationMs)
  }
  return {
    start: options.start,
    series: options.other ? [...amounts, rest] : amounts,
    uncachedTokens: Math.max(0, inputTokens - cachedTokens - cacheWriteTokens),
    cachedTokens,
    cacheWriteTokens,
    outputTokens,
    requests: options.entries.length,
    failures,
    ttftP50: percentile(ttft, 0.5),
    ttftP90: percentile(ttft, 0.9),
    durationP50: percentile(durations, 0.5),
    durationP90: percentile(durations, 0.9),
  }
}

/** Calls grouped under the grain start that holds each one; every start of the window is present, empty or not. */
const groupByStart = (entries: ReadonlyArray<UsageEntry>, starts: ReadonlyArray<number>, grain: UsageGrain, offset: number) => {
  const grouped = new Map<number, Array<UsageEntry>>(starts.map(start => [start, []]))
  for (const entry of entries) grouped.get(startOf(grain, entry.at, offset))?.push(entry)
  return grouped
}

const topThreadsOf = (entries: ReadonlyArray<UsageEntry>): UsageDashboard['topThreads'] => {
  const threads = new Map<string, { thread: string; project: string | null; at: number; requests: number; tokens: number; costMicros: number }>()
  for (const entry of entries) {
    if (entry.thread === undefined) continue
    const thread = threads.get(entry.thread) ?? { thread: entry.thread, project: entry.project, at: entry.at, requests: 0, tokens: 0, costMicros: 0 }
    threads.set(entry.thread, {
      thread: entry.thread,
      project: entry.at >= thread.at ? entry.project : thread.project,
      at: Math.max(entry.at, thread.at),
      requests: thread.requests + 1,
      tokens: thread.tokens + tokensOf(entry),
      costMicros: thread.costMicros + entry.costMicros,
    })
  }
  return [...threads.values()]
    .map(thread => ({ key: thread.thread, ...thread }))
    .toSorted(byCost)
    .slice(0, 10)
    .map(thread => ({ thread: thread.thread, project: thread.project, requests: thread.requests, tokens: thread.tokens, costMicros: thread.costMicros }))
}

/**
 * The dashboard for `[query.from, query.to)` from the calls of `[previousFrom, to)`: the store reads both windows at
 * once and this splits them. Entries outside both are ignored, so a store may over-read.
 */
export const foldDashboard = (query: UsageDashboardQuery, entries: ReadonlyArray<UsageEntry>): UsageDashboard => {
  const offset = (query.utcOffsetMinutes ?? 0) * 60_000
  const from = query.from
  const to = Math.max(query.to, from)
  const previousFrom = Math.max(0, from - (to - from))
  const group = query.group ?? 'model'
  const grain = grainFor(query.grain ?? 'day', from, to, offset)
  const current = entries.filter(entry => entry.at >= from && entry.at < to)
  const previous = entries.filter(entry => entry.at >= previousFrom && entry.at < from)

  const rows = [...Map.groupBy(current, entry => keyOf(entry, group))].map(([key, calls]) => ({ key, ...tallyOf(calls) })).toSorted(byCost)
  const other = rows.length > maxSeries + 1
  const series = rows.slice(0, other ? maxSeries : rows.length).map(row => row.key)

  const starts = startsOf({ grain, from, to, offset, limit: maxBuckets }).slice(0, maxBuckets)
  const byStart = groupByStart(current, starts, grain, offset)
  const buckets = starts.map(start => bucketOf({ start, entries: byStart.get(start) ?? [], group, series, other }))

  // The calendar is always days: the last 366 of the window when it is longer.
  const dayStarts = startsOf({ grain: 'day', from, to, offset, limit: Number.POSITIVE_INFINITY }).slice(-maxBuckets)
  const byDay = groupByStart(current, dayStarts, 'day', offset)
  const days = dayStarts.map(start => {
    const calls = byDay.get(start) ?? []
    return {
      start,
      requests: calls.length,
      tokens: calls.reduce((total, entry) => total + tokensOf(entry), 0),
      costMicros: calls.reduce((total, entry) => total + entry.costMicros, 0),
    }
  })

  return {
    from,
    to,
    previousFrom,
    grain,
    group,
    totals: tallyOf(current),
    previous: tallyOf(previous),
    series,
    other,
    buckets,
    rows,
    shares: {
      model: sharesOf(current, 'model'),
      account: sharesOf(current, 'account'),
      project: sharesOf(current, 'project'),
      purpose: sharesOf(current, 'purpose'),
    },
    days,
    topThreads: topThreadsOf(current),
  }
}
