import type { Quota, QuotaWindow } from './contracts.ts'

/**
 * Keeps an account inside its plan when nobody allowed extra usage. A provider with extra usage on does not refuse a turn
 * once a window is full: it bills it, silently. So the account has to stop before the window is full, and a reading only
 * proves that for as long as the window could not have filled since.
 */

const planKinds: ReadonlySet<QuotaWindow['kind']> = new Set(['session', 'weekly', 'monthly'])
const minute = 60_000

/**
 * How fast a window can fill, in points a minute. Measured on this project's own reading history (December 2026, gaps of 1 to
 * 5 minutes, several agents on one login): session p99 1.05 over 1943 readings, weekly p99 0.2 over 2338.
 */
const growthPerMinute = (window: QuotaWindow) => (window.kind === 'session' ? 1 : 0.2)

type Known = Pick<Quota, 'windows' | 'extraUsage' | 'checkedAt' | 'fullReadAt'>

type PlanVerdict =
  | { readonly _tag: 'clear' }
  /** The reading itself says these windows are full, or as good as: `until` is the last of their resets, when one is named. */
  | { readonly _tag: 'full'; readonly until: number | null; readonly labels: ReadonlyArray<string> }
  /** The reading left room, but these windows could have filled since it was taken. */
  | { readonly _tag: 'old'; readonly labels: ReadonlyArray<string>; readonly readAt: number }

const clear: PlanVerdict = { _tag: 'clear' }

/** The plan windows that hold the whole account: a window that names lanes is a provider credit, not a plan. */
const windowsOf = (quota: Pick<Quota, 'windows'>) => quota.windows.filter(window => planKinds.has(window.kind) && (window.gates?.length ?? 0) === 0)

/** Whether a full window would be billed although nobody allowed it. An extra-usage switch nobody could read is not one that is on. */
const applies = (account: { readonly allowExtraUsage: boolean }, quota: Pick<Quota, 'extraUsage'>) =>
  !account.allowExtraUsage && quota.extraUsage?.enabled === true

/** When every plan window of a reading was last read together: a turn's own report names only the one that binds. */
const readAt = (quota: Pick<Quota, 'checkedAt' | 'fullReadAt'>) => quota.fullReadAt ?? quota.checkedAt

/** When a window could be full at the earliest, from the reading alone. A period that ended since counts from zero. */
const fullAt = (window: QuotaWindow, taken: number, now: number, stopBefore: number) => {
  const over = window.resetsAt !== null && window.resetsAt <= now
  const [from, used] = over && window.resetsAt !== null ? [Math.max(window.resetsAt, taken), 0] : [taken, window.usedPercent]
  return from + (Math.max(0, 100 - stopBefore - used) / growthPerMinute(window)) * minute
}

const verdict = (input: {
  readonly account: { readonly allowExtraUsage: boolean }
  readonly quota: Known
  readonly now: number
  readonly stopBefore: number
}): PlanVerdict => {
  const { account, quota, now, stopBefore } = input
  if (!applies(account, quota)) return clear
  const windows = windowsOf(quota)
  const full = windows.filter(window => (window.resetsAt === null || window.resetsAt > now) && window.usedPercent + stopBefore >= 100)
  if (full.length > 0) {
    const resets = full.flatMap(window => (window.resetsAt === null ? [] : [window.resetsAt]))
    return { _tag: 'full', until: resets.length === 0 ? null : Math.max(...resets), labels: full.map(window => window.label) }
  }
  const taken = readAt(quota)
  const old = windows.filter(window => fullAt(window, taken, now, stopBefore) <= now)
  return old.length === 0 ? clear : { _tag: 'old', labels: old.map(window => window.label), readAt: taken }
}

/** When the reading stops proving room: the next read has to land before it. Null while the guard has nothing to say. */
const provesUntil = (input: {
  readonly account: { readonly allowExtraUsage: boolean }
  readonly quota: Known
  readonly now: number
  readonly stopBefore: number
}): number | null => {
  const windows = applies(input.account, input.quota) ? windowsOf(input.quota) : []
  return windows.length === 0 ? null : Math.min(...windows.map(window => fullAt(window, readAt(input.quota), input.now, input.stopBefore)))
}

/** Why routing skips the account, in one line that says what the owner decided. */
const reason = (found: Exclude<PlanVerdict, { readonly _tag: 'clear' }>, now: number) =>
  found._tag === 'full'
    ? `${found.labels.join(', ')}; extra usage is off for this account, so it stops before the provider bills it`
    : `${found.labels.join(', ')} last read ${Math.round((now - found.readAt) / minute)} min ago and could be full by now; extra usage is off for this account, so it waits for a new reading`

export class PlanGuard {
  static readonly applies = applies
  static readonly verdict = verdict
  static readonly provesUntil = provesUntil
  static readonly reason = reason
}
