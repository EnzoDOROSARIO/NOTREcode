import type { BudgetMetric } from './contracts.ts'

const amounts = {
  costMicros: value => `$${(value / 1_000_000).toFixed(value < 10_000_000 ? 4 : 2)}`,
  tokens: value => `${value} tokens`,
  calls: value => `${value} calls`,
  wallMillis: value => `${Math.round(value / 1000)}s`,
  quotaPercent: value => `${value}%`,
  quotaShare: value => `${value}%`,
} satisfies Record<BudgetMetric, (value: number) => string>

/** A budget's value in its metric's unit, as the header chip and Settings › Budgets write it. */
export const amount = (metric: BudgetMetric, value: number) => amounts[metric](value)
