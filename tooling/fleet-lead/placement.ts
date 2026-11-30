import type { Host } from './config.ts'

/**
 * Cap-aware placement: which host starts the next agent session. The shell version kept the caps and the live counts in a
 * bash array with two of three hosts probed; here the caps come from the config and the live counts are handed in, so the
 * decision is testable and the caller owns how a count is read (ssh, ps, a tmux listing).
 */

export interface ActiveCount {
  readonly host: string
  readonly active: number
}

export interface PlacementInput {
  readonly hosts: ReadonlyArray<Host>
  readonly active: ReadonlyArray<ActiveCount>
  readonly need: number
  readonly freeDisk?: ReadonlyArray<{ readonly host: string; readonly bytes: number }> | undefined
  /** Only hosts listing this role are eligible; omitted means every host. */
  readonly role?: string | undefined
}

export interface Placement {
  /** One host name per session, in the order the sessions should start. */
  readonly assignments: ReadonlyArray<string>
  readonly unplaced: number
  /** Active counts naming a host the config does not have: a typo or a removed machine, reported rather than ignored. */
  readonly unknown: ReadonlyArray<string>
  /**
   * Hosts with a reading the tool could not trust — negative, fractional, or two readings that disagree. The host is left
   * out of placement entirely, because subtracting a wrong count is how a host gets overfilled; the name is reported so a
   * scheduler that answers twice can be fixed. Separate from `unknown`: this host exists, its reading does not.
   */
  readonly invalidCounts: ReadonlyArray<string>
}

/** Vibe sessions die with ENOSPC, so a host under this much free disk counts as full (launch-pending.sh, 2026-11-29). */
const minimumFreeDisk = 8 * 1024 ** 3

const diskIndex = (readings: NonNullable<PlacementInput['freeDisk']>): ReadonlyMap<string, number | null> => {
  const disk = new Map<string, number | null>()
  for (const reading of readings) {
    const earlier = disk.get(reading.host)
    if (!Number.isFinite(reading.bytes) || reading.bytes < 0 || earlier === null || (earlier !== undefined && earlier !== reading.bytes)) {
      disk.set(reading.host, null)
    } else {
      disk.set(reading.host, reading.bytes)
    }
  }
  return disk
}

/**
 * A supplied reading list means every host must carry one: a probe that failed for one host is a host that may be full, and
 * treating a missing measurement as unlimited space is how a session lands on the disk that just ran out.
 */
const hasDiskRoom = (disk: ReadonlyMap<string, number | null> | undefined, host: string): boolean => {
  if (disk === undefined) return true
  const bytes = disk.get(host)
  return bytes !== undefined && bytes !== null && bytes >= minimumFreeDisk
}

export const place = (input: PlacementInput): Placement => {
  const known = new Set(input.hosts.map(host => host.name))
  const unknown: Array<string> = []
  const invalidCounts: Array<string> = []
  const readings = new Map<string, number>()

  for (const count of input.active) {
    if (!known.has(count.host)) {
      if (!unknown.includes(count.host)) unknown.push(count.host)
      continue
    }
    // A count arrives from a scheduler, so it is external data: a whole, non-negative number or nothing.
    if (!Number.isSafeInteger(count.active) || count.active < 0) {
      if (!invalidCounts.includes(count.host)) invalidCounts.push(count.host)
      readings.delete(count.host)
      continue
    }
    const earlier = readings.get(count.host)
    if (earlier !== undefined && earlier !== count.active) {
      // Two readings that disagree say the host's count is unknown, not that either reading is right.
      if (!invalidCounts.includes(count.host)) invalidCounts.push(count.host)
      readings.delete(count.host)
      continue
    }
    if (!invalidCounts.includes(count.host)) readings.set(count.host, count.active)
  }

  // A role filter narrows who may run the work; a host outside it still reports its bad reading, since the count is wrong
  // whatever the filter. Everything downstream reads the validated index, never the raw list.
  const eligible = input.hosts.filter(host => input.role === undefined || (host.roles ?? []).includes(input.role))
  const need = Math.max(input.need, 0)
  const activeOf = (name: string) => readings.get(name) ?? 0
  // An invalid reading leaves no room to trust, so that host carries no capacity at all rather than a guessed one.
  const remaining = new Map(eligible.map(host => [host.name, invalidCounts.includes(host.name) ? 0 : host.sessions - activeOf(host.name)]))
  const assignments: Array<string> = []
  const disk = input.freeDisk === undefined ? undefined : diskIndex(input.freeDisk)

  for (let index = 0; index < need; index += 1) {
    const candidate = eligible
      .filter(host => (remaining.get(host.name) ?? 0) > 0 && hasDiskRoom(disk, host.name))
      .sort((left, right) => {
        const byRoom = (remaining.get(right.name) ?? 0) - (remaining.get(left.name) ?? 0)
        if (byRoom !== 0) return byRoom
        return right.sessions - left.sessions
      })[0]
    if (candidate === undefined) break
    assignments.push(candidate.name)
    remaining.set(candidate.name, (remaining.get(candidate.name) ?? 0) - 1)
  }

  return { assignments, unplaced: need - assignments.length, unknown, invalidCounts }
}
