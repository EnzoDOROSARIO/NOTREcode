import type { Budget } from './contracts.ts'

const day = 86_400_000

export interface WindowSpan {
  /** Inclusive; spend before it does not count. */
  readonly start: number
  /** Exclusive; `null` for windows without an end (run, rolling, total). */
  readonly end: number | null
  /** Identifies one window for once-per-window alerts: the calendar start, or the rolling period's bucket. */
  readonly bucket: number
}

/** The window `now` falls in. Calendar windows are UTC; weeks start on Monday. */
const windowAt = (budget: Budget, now: number): WindowSpan => {
  switch (budget.window) {
    case 'run':
    case 'total':
      return { start: 0, end: null, bucket: 0 }
    case 'rolling': {
      const span = (budget.rollingMinutes ?? 60) * 60_000
      return { start: now - span, end: null, bucket: Math.floor(now / span) * span }
    }
    case 'day': {
      const start = Math.floor(now / day) * day
      return { start, end: start + day, bucket: start }
    }
    case 'week': {
      const midnight = Math.floor(now / day) * day
      // 1970-01-01 was a Thursday: day 0 of the epoch is weekday 3 counted from Monday.
      const start = midnight - ((Math.floor(now / day) + 3) % 7) * day
      return { start, end: start + 7 * day, bucket: start }
    }
    case 'month': {
      const date = new Date(now)
      const start = Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), 1)
      return { start, end: Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + 1, 1), bucket: start }
    }
  }
}

/** Spend at the end of the window if the rate since its start holds; `null` for windows without an end. */
const forecastOf = (input: { readonly spent: number; readonly span: WindowSpan; readonly now: number }): number | null => {
  if (input.span.end === null) return null
  const elapsed = Math.max(1, input.now - input.span.start)
  return Math.round((input.spent * (input.span.end - input.span.start)) / elapsed)
}

const units = { costMicros: 'µ$', tokens: ' tokens', calls: ' calls', wallMillis: ' ms', quotaPercent: '%', quotaShare: '%' } satisfies Record<
  Budget['metric'],
  string
>

const windowWords = (budget: Budget): string => {
  if (budget.window === 'rolling') return `the last ${budget.rollingMinutes ?? 60} minutes`
  return budget.window === 'run' ? 'this run tree' : `this ${budget.window}`
}

/** Window arithmetic and the words a refusal uses for a budget's unit and window. */
export class BudgetWindows {
  static readonly at = windowAt
  static readonly forecast = forecastOf
  static readonly unit = (budget: Budget): string => units[budget.metric]
  static readonly words = windowWords
}
