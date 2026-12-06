import type { BudgetMetric } from './contracts.ts'

const amounts = {
  // Cents from one cent up (`$5.20`, not `$5.2000`); under a cent the digits that show it is not zero (`$0.0049`).
  costMicros: value => `$${(value / 1_000_000).toFixed(value < 10_000 ? 4 : 2)}`,
  tokens: value => `${value.toLocaleString('en-US')} tokens`,
  calls: value => `${value.toLocaleString('en-US')} calls`,
  wallMillis: value => `${Math.round(value / 1000)}s`,
  quotaPercent: value => `${value}%`,
  quotaShare: value => `${value}%`,
} satisfies Record<BudgetMetric, (value: number) => string>

/** A budget's value in its metric's unit, as the header chip and Settings › Budgets write it. */
export const amount = (metric: BudgetMetric, value: number) => amounts[metric](value)
