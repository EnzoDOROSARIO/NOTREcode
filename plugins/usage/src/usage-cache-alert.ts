import { Kernel, type KernelShape } from '@notrecode/kernel/kernel-service'
import { type HealthReportInput, openHealth, reportHealth } from '@notrecode/runtime-contracts/health'
import { Clock, Effect, Schema } from 'effect'
import { type CacheFallModel, recentDays } from './usage-cache-falls.ts'
import { causeLabel } from './usage-cause-words.ts'
import { usageCacheFalls } from './usage-contracts.ts'

/** The health source of the cache alert: `health.list` shows its open falls under this name. */
const cacheAlertSource = 'usage.cache'

/** A fall the alert already reported is repeated at most this often (30 days), so a model that stays low is not a daily notice. */
const cacheAlertNoticeEveryMillis = 30 * 86_400_000

const dayMs = 86_400_000
/** A thread's title is cut at this many characters in the alert. */
const titleLimit = 60
/** The whole detail of one alert, in characters. */
const detailLimit = 500

/** The Usage page the owner reads the cache hit on: where a fall is looked at. */
const hint = 'Open Usage and look at "Cache hit ratio" and "Cache misses". Change "Cache alert" in Settings, under Usage, to move or stop this warning.'
/** The Usage page the owner reads the expired text on: where a rise is looked at. */
const expiredHint = 'Open Usage and look at "Cache misses". Change "Cache alert" in Settings, under Usage, to move or stop this warning.'

const hitPrefix = 'The cache hit of '
const expiredPrefix = 'Much of the cache of '
const hitProblem = (model: string) => `${hitPrefix}${model} fell`
const expiredProblem = (model: string) => `${expiredPrefix}${model} expired`

const monthNames = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']

/** The judged day as the alert names it: `23 Dec (UTC)`. */
const dayLabel = (day: number) => {
  const date = new Date(day)
  return `${date.getUTCDate()} ${monthNames[date.getUTCMonth()]} (UTC)`
}

/** A thread in the alert: its title cut at 60 characters, or `thread <first 8 characters>` when no title can be read. */
const threadName = (thread: string, titles: ReadonlyMap<string, string>) => {
  const title = titles.get(thread)
  if (title === undefined || title.trim() === '') return `thread ${thread.slice(0, 8)}`
  return title.slice(0, titleLimit)
}

/** Tokens in millions with one decimal, or `under 0.1 million` below that. */
const millions = (tokens: number) => (tokens < 100_000 ? 'under 0.1 million' : `${(tokens / 1_000_000).toFixed(1)} million`)

/**
 * The sentence under a fall: the hit on the judged day, the usual hit, the model it is compared with (only when that is another
 * model), the cause and the threads that missed most. At most {@link detailLimit} characters.
 */
export const alertDetail = (model: CacheFallModel, titles: ReadonlyMap<string, string>, day: number): string => {
  if (model.hit === null || model.usual === null) return 'The cache hit could not be measured.'
  const compared = model.comparedWith === null || model.comparedWith === model.model ? '' : ` (compared with ${model.comparedWith}, the model used before it)`
  const cause = model.cause === null ? 'The cause was not recorded.' : `Largest cause: ${causeLabel(model.cause)}.`
  const threads = model.threads.length === 0 ? '' : ` Most affected: ${model.threads.map(entry => `"${threadName(entry.thread, titles)}"`).join(', ')}.`
  const text = `${model.hit.toFixed(1)}% of the prompt came from the cache on ${dayLabel(day)}, ${model.usual.toFixed(1)}% is usual${compared}. ${cause}${threads}`
  return text.length > detailLimit ? `${text.slice(0, detailLimit - 1)}…` : text
}

/** The sentence under a rise of expired text: the tokens paid for again on the judged day, the usual tokens, and the threads that expired most. */
const expiredDetail = (model: CacheFallModel, titles: ReadonlyMap<string, string>, day: number): string => {
  const expired = model.expired
  const threads = expired.threads.length === 0 ? '' : ` Most affected: ${expired.threads.map(entry => `"${threadName(entry.thread, titles)}"`).join(', ')}.`
  const text = `${millions(expired.tokens)} tokens were paid for again on ${dayLabel(day)} because their cache had expired, ${millions(expired.usualTokens ?? 0)} is usual for ${model.model}.${threads}`
  return text.length > detailLimit ? `${text.slice(0, detailLimit - 1)}…` : text
}

/** The first page of the thread list, read by its operation id and decoded here: the alert does not load the threads plugin. */
const TitlePage = Schema.Struct({ threads: Schema.Array(Schema.Struct({ id: Schema.String, title: Schema.String })) })
const decodeTitles = Schema.decodeUnknownEffect(TitlePage)

/** The titles of the threads on the first page of the thread list, the way the Usage page names them. A failure names none. */
const titlesOf = (kernel: KernelShape) =>
  kernel.invokeEncoded('threads.list', { limit: 200 }).pipe(
    Effect.flatMap(decodeTitles),
    Effect.map(page => new Map(page.threads.map(thread => [thread.id, thread.title] as const))),
    Effect.catch(() => Effect.succeed(new Map<string, string>())),
  )

/**
 * One look at the cache of every model. The judgement is `usage.cacheFalls` (the kernel decides, this pass only reports).
 *
 * The cache hit: a model that fell reports a failed health entry, once until its notice is due again. An open entry closes
 * only when every row of its model is steady, or has no counted day in the last three UTC days; a model still low, between or
 * unknown with a recent counted day keeps its entry open.
 *
 * The expired text (only when `expired` is on): a model whose expired text rose on the judged day reports a failed entry, once
 * in 30 days. An open entry closes when no row of its model rose on the judged day or on the day before; with `expired` off,
 * every open entry of this problem closes on the next look. The two problems never open or close each other.
 *
 * Requires `Kernel`, as the pass of a plugin setup provides it.
 */
export const cacheAlertPass = Effect.fn('usage cache alert look')(function* (settings: { readonly expired: boolean }) {
  const kernel = yield* Kernel
  const now = yield* Clock.currentTimeMillis
  const falls = yield* kernel.invoke(usageCacheFalls, { at: now })
  const titles = yield* titlesOf(kernel)
  const recentFrom = falls.day - (recentDays - 1) * dayMs

  // A model name under two providers is one problem: its first fallen row (the most called) names it.
  const fallen = new Map<string, CacheFallModel>()
  for (const model of falls.models) {
    const problem = hitProblem(model.model)
    if (model.state === 'fallen' && !fallen.has(problem)) fallen.set(problem, model)
  }
  for (const [problem, model] of fallen) {
    const report: HealthReportInput = {
      source: cacheAlertSource,
      problem,
      hint,
      error: alertDetail(model, titles, falls.day),
      notifyEveryMillis: cacheAlertNoticeEveryMillis,
    }
    yield* reportHealth(report)
  }

  // The same name under two providers is one problem, as for the hit: the first risen row names it.
  const risen = new Map<string, CacheFallModel>()
  if (settings.expired) {
    for (const model of falls.models) {
      const problem = expiredProblem(model.model)
      if (model.expired.state === 'risen' && !risen.has(problem)) risen.set(problem, model)
    }
    for (const [problem, model] of risen) {
      const report: HealthReportInput = {
        source: cacheAlertSource,
        problem,
        hint: expiredHint,
        error: expiredDetail(model, titles, falls.day),
        notifyEveryMillis: cacheAlertNoticeEveryMillis,
      }
      yield* reportHealth(report)
    }
  }

  const open = yield* openHealth(source => source === cacheAlertSource)
  for (const entry of open) {
    if (entry.problem.startsWith(hitPrefix)) {
      if (fallen.has(entry.problem)) continue
      const rows = falls.models.filter(model => hitProblem(model.model) === entry.problem)
      const closed = rows.every(row => row.state === 'steady' || row.countedDay === null || row.countedDay < recentFrom)
      if (closed) yield* reportHealth({ source: cacheAlertSource, problem: entry.problem, hint, status: 'recovered' })
    } else if (entry.problem.startsWith(expiredPrefix)) {
      if (risen.has(entry.problem)) continue
      const rows = falls.models.filter(model => expiredProblem(model.model) === entry.problem)
      const closed = !settings.expired || rows.every(row => row.expired.state !== 'risen' && !row.expired.roseDayBefore)
      if (closed) yield* reportHealth({ source: cacheAlertSource, problem: entry.problem, hint: expiredHint, status: 'recovered' })
    }
  }

  return { judged: falls.models.length, fallen: fallen.size, risen: risen.size }
})
