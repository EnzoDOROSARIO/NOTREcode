import type { BudgetMetric } from './contracts.ts'

const amounts = {
  // Cents (`$5.20`, never `$5.2000`); under a cent, "under $0.01" keeps the sign and says nothing false.
  costMicros: value => (value > 0 && value < 10_000 ? '<$0.01' : `$${(value / 1_000_000).toFixed(2)}`),
  tokens: value => `${value.toLocaleString('en-US')} tokens`,
  calls: value => `${value.toLocaleString('en-US')} calls`,
  wallMillis: value => `${Math.round(value / 1000)}s`,
  quotaPercent: value => `${value}%`,
  quotaShare: value => `${value}%`,
} satisfies Record<BudgetMetric, (value: number) => string>

/** A budget's value in its metric's unit, as the header chip and Settings › Budgets write it. */
export const amount = (metric: BudgetMetric, value: number) => amounts[metric](value)
