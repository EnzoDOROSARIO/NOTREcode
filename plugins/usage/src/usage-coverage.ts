import type { UsageGroupBy } from '@notrecode/runtime-contracts/usage'

const dayMillis = 86_400_000

/** How far back the calls that start at `before` reach, in whole days: what a view of single calls says it covers. */
export const lastDays = (before: number, now: number) => {
  const days = Math.max(1, Math.floor((now - before) / dayMillis))
  return days === 1 ? 'last day' : `last ${days} days`
}

/**
 * The line under a report that misses its oldest calls (`uncountedBefore`), or none. Calls by run exist only for the
 * calls still stored one by one; every other breakdown misses the days archived without their thread and participant.
 */
export const uncountedLine = (options: { readonly groupBy: UsageGroupBy; readonly before: number | undefined; readonly now: number }) => {
  if (options.before === undefined) return undefined
  if (options.groupBy === 'run') return `calls by run cover the ${lastDays(options.before, options.now)}`
  return `calls before ${new Date(options.before).toISOString().slice(0, 10)} are not counted in this view yet`
}
