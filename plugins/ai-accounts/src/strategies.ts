import type { Candidate } from './contracts.ts'

const byPriority = (left: Candidate, right: Candidate) => left.account.priority - right.account.priority || left.account.createdAt - right.account.createdAt

const ids = (candidates: ReadonlyArray<Candidate>) => candidates.map(candidate => candidate.account.id)

const hour = 60 * 60_000

/**
 * Under this many percent left in any plan window, `expires-first` starts work elsewhere when it can. A week fills by at
 * most 0.2 points a minute in 99 of 100 readings (`plan-guard.ts`), so 5 points hold a turn of about 25 minutes.
 */
const nearlySpentPercent = 5

/** Percent lost per hour if nobody uses it; the last hour counts as a whole one, so a few seconds never beat everything. */
const lostPerHour = (candidate: Candidate, now: number) =>
  candidate.expiring === null ? null : candidate.expiring.remainingPercent / Math.max(1, (candidate.expiring.endsAt - now) / hour)

/** 0: a known end and room for a turn, 1: no reading that says, 2: nearly spent. */
const expiryGroup = (candidate: Candidate) => {
  if (candidate.remainingPercent !== null && candidate.remainingPercent < nearlySpentPercent) return 2
  return candidate.expiring === null ? 1 : 0
}

/**
 * The built-in `accounts.rank` strategies. Every one breaks ties by priority, then by age; accounts added in the same
 * millisecond keep the order they were given in, which is the order they were added in.
 */
export const rankBy = {
  /** Lowest `priority` first. */
  priority: (candidates: ReadonlyArray<Candidate>) => ids([...candidates].sort(byPriority)),
  /** Most plan quota left first; accounts with unknown quota after every known one. */
  mostRemaining: (candidates: ReadonlyArray<Candidate>) =>
    ids(
      [...candidates].sort((left, right) => {
        if (left.remainingPercent === null || right.remainingPercent === null) {
          if (left.remainingPercent !== right.remainingPercent) return left.remainingPercent === null ? 1 : -1
          return byPriority(left, right)
        }
        return right.remainingPercent - left.remainingPercent || byPriority(left, right)
      }),
    ),
  /**
   * The plan quota lost soonest first: percent left of the week or month for each hour until it ends. Accounts with no known
   * end come after those, and nearly spent ones last: a long turn started there could not finish.
   */
  expiresFirst: (candidates: ReadonlyArray<Candidate>, now: number) =>
    ids(
      [...candidates].sort(
        (left, right) => expiryGroup(left) - expiryGroup(right) || (lostPerHour(right, now) ?? 0) - (lostPerHour(left, now) ?? 0) || byPriority(left, right),
      ),
    ),
  /** Least recently selected first (never selected before anything), so load spreads over every usable account. */
  roundRobin: (candidates: ReadonlyArray<Candidate>) =>
    ids([...candidates].sort((left, right) => (left.lastUsedAt ?? -1) - (right.lastUsedAt ?? -1) || byPriority(left, right))),
  /** The thread's previous account while it stays usable, then priority. */
  sticky: (candidates: ReadonlyArray<Candidate>, pinned: string | null) => {
    const ordered = ids([...candidates].sort(byPriority))
    return pinned !== null && ordered.includes(pinned) ? [pinned, ...ordered.filter(id => id !== pinned)] : ordered
  },
}
