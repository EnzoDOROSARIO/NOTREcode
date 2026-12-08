// The new-budget form's sentence and its problem line: pure helpers, so the test and the view read the same words.

import type { BudgetMetric, BudgetScope, BudgetWindow } from '../contracts.ts'

/** The draft the form edits. */
export interface FormDraft {
  readonly id: string
  readonly scope: BudgetScope
  readonly metric: BudgetMetric
  readonly window: BudgetWindow
  readonly limit: string
}

/** The metrics the form offers: the whole domain's subset its four fields can state. */
export const formMetrics = ['costMicros', 'tokens', 'calls'] as const

/** The windows the form offers. */
export const formWindows = ['day', 'week', 'month', 'total'] as const

/** The scopes the form offers. */
export const formScopes = ['installation', 'project', 'thread', 'agent', 'participant'] as const

/** What the form counts, in the form's words (`Spend`, `tokens`, `model calls`). */
const METRIC_WORDS = {
  costMicros: 'Spend',
  tokens: 'tokens',
  calls: 'model calls',
  wallMillis: 'wall time',
  quotaPercent: 'quota %',
  quotaShare: 'quota share',
} as const satisfies Record<FormDraft['metric'], string>

const counts = (metric: FormDraft['metric']) => METRIC_WORDS[metric]

/** Over what window, never a bare `per month` with no number in front of it. */
const WINDOW_WORDS = {
  month: 'each month',
  day: 'each day',
  week: 'each week',
  run: 'each run',
  rolling: 'over the rolling window',
  total: 'in total',
} as const satisfies Record<FormDraft['window'], string>

const over = (window: FormDraft['window']) => WINDOW_WORDS[window]

/** Who the limit covers, in the row's words (`Installation`, `Each project`). */
const covers = {
  installation: 'the installation',
  project: 'each project',
  thread: 'each thread',
  agent: 'each agent',
  participant: 'each person',
  trigger: 'each trigger',
  run: 'each run',
} as const satisfies Record<FormDraft['scope'], string>

/** The new-budget form's words: one sentence, its thresholds, its problem line and whether it may save. */
export class BudgetForm {
  /** `$25`, `25 tokens`, `1,000 model calls`: the typed amount in the metric's unit. */
  static amountOf(draft: Pick<FormDraft, 'metric' | 'limit'>): string {
    const typed = Number(draft.limit)
    if (draft.limit.trim() === '' || !Number.isFinite(typed)) return ''
    const shown = new Intl.NumberFormat('en-US', { maximumFractionDigits: 2 }).format(typed)
    return draft.metric === 'costMicros' ? `$${shown}` : `${shown} ${counts(draft.metric)}`
  }

  /**
   * The three questions answered in one sentence, `Spend at most $25 each month for each project`: it is what the
   * person is about to create, and it is why the form needs no helper text.
   */
  static sentenceOf(draft: FormDraft): string {
    const amount = BudgetForm.amountOf(draft)
    // Before anything is typed the sentence still says what the three answers build, with the amount left out.
    if (amount === '') return `${counts(draft.metric)} ${over(draft.window)}, for ${covers[draft.scope]}: set an amount`
    return `${counts(draft.metric) === 'Spend' ? 'Spend at most' : 'Use at most'} ${amount} ${over(draft.window)} for ${covers[draft.scope]}`
  }

  /** The thresholds in the same unit: the two percentages people do not edit from this form. */
  static thresholdsOf(draft: FormDraft): string {
    const amount = BudgetForm.amountOf(draft)
    if (amount === '') return ''
    const limit = Number(draft.limit)
    const warn = new Intl.NumberFormat('en-US', { maximumFractionDigits: 2 }).format(Number((limit * 0.8).toFixed(2)))
    const warnShown = draft.metric === 'costMicros' ? `$${warn}` : warn
    return `Warn at 80% (${warnShown}), stop runs at 100% (${amount}).`
  }

  /** The one line under the field a problem belongs to; `null` while the draft says nothing wrong. */
  static problemOf(draft: FormDraft): { readonly field: 'limit' | 'id'; readonly text: string } | null {
    const typed = draft.limit.trim()
    const value = Number(typed)
    if (typed !== '' && (!Number.isFinite(value) || value < 0)) return { field: 'limit', text: 'A limit is a number above zero.' }
    if (typed !== '' && draft.metric !== 'costMicros' && !Number.isInteger(value))
      return { field: 'limit', text: 'This limit counts whole things: use a whole number.' }
    // The stored count is an Int: a dollars amount is micro-dollars, a token or a call is itself.
    const stored = draft.metric === 'costMicros' ? Math.round(value * 1_000_000) : value
    if (!Number.isSafeInteger(stored)) return { field: 'limit', text: 'That is more than this budget can count.' }
    return null
  }

  /** Whether the form may save: a positive limit and nothing wrong with the rest. */
  static canSave(draft: FormDraft): boolean {
    return Number(draft.limit.trim()) > 0 && BudgetForm.problemOf(draft) === null
  }

  /** Whether the sentence's "how often" reads: a custom period in the draft is one the form does not offer. */
  static savable(draft: FormDraft): boolean {
    return BudgetForm.canSave(draft) && formWindows.some(each => each === draft.window) && formMetrics.some(each => each === draft.metric)
  }
}
