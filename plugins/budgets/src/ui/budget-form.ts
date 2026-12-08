// The new-budget form's sentence and its problem line: pure helpers, so the test and the view read the same words.

/** The draft the form edits. */
export interface FormDraft {
  readonly id: string
  readonly scope: 'installation' | 'project' | 'thread' | 'agent' | 'participant'
  readonly metric: 'costMicros' | 'tokens' | 'calls'
  readonly window: 'day' | 'week' | 'month' | 'total'
  readonly limit: string
}

const unitOf = (metric: FormDraft['metric']) => (metric === 'costMicros' ? '$' : metric === 'tokens' ? 'tokens' : 'calls')

/** What the form counts, in the form's words (`Spend`, `tokens`, `model calls`). */
const counts = (metric: FormDraft['metric']) => (metric === 'costMicros' ? 'Spend' : metric === 'tokens' ? 'tokens' : 'model calls')

/** Over what window, never a bare `per month` with no number in front of it. */
const over = (window: FormDraft['window']) => (window === 'month' ? 'each month' : window === 'day' ? 'each day' : window === 'week' ? 'each week' : 'in total')

/** Who the limit covers, in the row's words (`Installation`, `Each project`). */
const covers = {
  installation: 'the installation',
  project: 'each project',
  thread: 'each thread',
  agent: 'each agent',
  participant: 'each person',
} as const satisfies Record<FormDraft['scope'], string>

/** `$25`, `25 tokens`, `1,000 model calls`: the typed amount in the metric's unit. */
export const amountOf = (draft: Pick<FormDraft, 'metric' | 'limit'>): string => {
  const typed = Number(draft.limit)
  if (draft.limit.trim() === '' || !Number.isFinite(typed)) return ''
  const shown = new Intl.NumberFormat('en-US', { maximumFractionDigits: 2 }).format(typed)
  return draft.metric === 'costMicros' ? `$${shown}` : `${shown} ${counts(draft.metric)}`
}

/**
 * The three questions answered in one sentence, `Spend at most $25 each month for each project`: it is what the
 * person is about to create, and it is why the form needs no helper text.
 */
export const sentenceOf = (draft: FormDraft): string => {
  const amount = amountOf(draft)
  // Before anything is typed the sentence still says what the three answers build, with the amount left out.
  if (amount === '') return `${counts(draft.metric)} ${over(draft.window)}, for ${covers[draft.scope]}: set an amount`
  return `${counts(draft.metric) === 'Spend' ? 'Spend at most' : 'Use at most'} ${amount} ${over(draft.window)} for ${covers[draft.scope]}`
}

/** The thresholds in the same unit: the two percentages people do not edit from this form. */
export const thresholdsOf = (draft: FormDraft): string => {
  const amount = amountOf(draft)
  if (amount === '') return ''
  const limit = Number(draft.limit)
  const warn = new Intl.NumberFormat('en-US', { maximumFractionDigits: 2 }).format(Number((limit * 0.8).toFixed(2)))
  const warnShown = draft.metric === 'costMicros' ? `$${warn}` : warn
  return `Warn at 80% (${warnShown}), stop runs at 100% (${amount}).`
}

/** The one line under the field a problem belongs to; `null` while the draft says nothing wrong. */
export const problemOf = (draft: FormDraft): { readonly field: 'limit' | 'id'; readonly text: string } | null => {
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
export const canSave = (draft: FormDraft): boolean => Number(draft.limit.trim()) > 0 && problemOf(draft) === null

/** Whether the sentence's "how often" reads: a custom period in the draft is one the form does not offer. */
export const savable = (draft: FormDraft): boolean => canSave(draft) && windowChoices.includes(draft.window) && formMetrics.includes(draft.metric)

/** The window choices, as the form offers them. */
export const windowChoices = ['day', 'week', 'month', 'total'] as const satisfies ReadonlyArray<FormDraft['window']>

/** The metrics the form offers. */
export const formMetrics = ['costMicros', 'tokens', 'calls'] as const satisfies ReadonlyArray<FormDraft['metric']>
