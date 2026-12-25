import type { Candidate } from './contracts.ts'

const byPriority = (left: Candidate, right: Candidate) => left.account.priority - right.account.priority || left.account.createdAt - right.account.createdAt

const ids = (candidates: ReadonlyArray<Candidate>) => candidates.map(candidate => candidate.account.id)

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
  /** Least recently selected first (never selected before anything), so load spreads over every usable account. */
  roundRobin: (candidates: ReadonlyArray<Candidate>) =>
    ids([...candidates].sort((left, right) => (left.lastUsedAt ?? -1) - (right.lastUsedAt ?? -1) || byPriority(left, right))),
  /** The thread's previous account while it stays usable, then priority. */
  sticky: (candidates: ReadonlyArray<Candidate>, pinned: string | null) => {
    const ordered = ids([...candidates].sort(byPriority))
    return pinned !== null && ordered.includes(pinned) ? [pinned, ...ordered.filter(id => id !== pinned)] : ordered
  },
}
