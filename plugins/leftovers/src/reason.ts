import type { Leftover } from './contracts.ts'

/**
 * Why a leftover needs a decision, judged in one place: the panel's grouping, its chips and the Storage panel's reclaim
 * read the same answer, so two screens cannot disagree about the same copy. `safe` is not a reason here — it is the
 * absence of every one, which is what makes "select all safe" mean "nothing to lose" rather than "labelled safe".
 *
 * Precedence, most protecting first: something holds it, then work nothing durable keeps, then files a delete would
 * destroy, then a read that could not answer. A copy can carry several at once, which is why the reason is a list and the
 * row's counters are drawn whatever group it sits in.
 */

/** Every reason a leftover can need a decision, in precedence order. */
export const leftoverReasons = ['in-use', 'unlanded', 'ignored-files', 'unreadable'] as const
export type LeftoverReason = (typeof leftoverReasons)[number]

/** The reasons one leftover carries, most protecting first. */
export const reasonsOf = (item: Leftover): ReadonlyArray<LeftoverReason> => {
  const reasons: Array<LeftoverReason> = []
  if ((item.inUse ?? null) !== null) reasons.push('in-use')
  if ((item.commits ?? 0) > 0) reasons.push('unlanded')
  if ((item.ignoredFiles ?? 0) > 0) reasons.push('ignored-files')
  // An owner that neither removed it nor explained it with work or files could not read it: a doubt protects the copy.
  if (!item.removable && (item.commits ?? 0) === 0 && (item.ignoredFiles ?? 0) === 0 && item.blocker !== null) reasons.push('unreadable')
  return reasons
}

/** Nothing to lose: no holder, no unlanded work, no ignored file, no doubt. */
export const isSafe = (item: Leftover): boolean => reasonsOf(item).length === 0

/** The one reason a row groups under: the most protecting one, or `safe` when there is none. */
export const primaryReason = (item: Leftover): LeftoverReason | 'safe' => reasonsOf(item)[0] ?? 'safe'

/** What a person reads beside a row's reason, in the words the group header uses. */
export const reasonLabels: Readonly<Record<LeftoverReason | 'safe', string>> = {
  'in-use': 'In use',
  unlanded: 'Holds work',
  'ignored-files': 'Ignored files',
  unreadable: 'Unreadable',
  safe: 'Safe',
}

/** The group order of the board: what needs the person first, the free money last (Linear's triage order, inverted so the easy win is one key away). */
export const reasonOrder: ReadonlyArray<LeftoverReason | 'safe'> = ['unlanded', 'ignored-files', 'unreadable', 'safe']
