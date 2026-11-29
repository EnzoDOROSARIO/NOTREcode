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
  /** Only hosts listing this role are eligible; omitted means every host. */
  readonly role?: string | undefined
}

export interface Placement {
  /** One host name per session, in the order the sessions should start. */
  readonly assignments: ReadonlyArray<string>
  readonly unplaced: number
  /** Active counts naming a host the config does not have: a typo or a removed machine, reported rather than ignored. */
  readonly unknown: ReadonlyArray<string>
}

export const place = (input: PlacementInput): Placement => {
  const eligible = input.role === undefined ? input.hosts : input.hosts.filter(host => (host.roles ?? []).includes(input.role ?? ''))
  const known = new Set(input.hosts.map(host => host.name))
  const unknown = input.active.map(count => count.host).filter(name => !known.has(name))
  const activeOf = (name: string) => input.active.find(count => count.host === name)?.active ?? 0
  const remaining = new Map(eligible.map(host => [host.name, host.sessions - activeOf(host.name)]))
  const assignments: Array<string> = []

  for (let index = 0; index < Math.max(input.need, 0); index += 1) {
    const candidate = eligible
      .filter(host => (remaining.get(host.name) ?? 0) > 0)
      .sort((left, right) => {
        const byRoom = (remaining.get(right.name) ?? 0) - (remaining.get(left.name) ?? 0)
        if (byRoom !== 0) return byRoom
        return right.sessions - left.sessions
      })[0]
    if (candidate === undefined) break
    assignments.push(candidate.name)
    remaining.set(candidate.name, (remaining.get(candidate.name) ?? 0) - 1)
  }

  return { assignments, unplaced: Math.max(input.need, 0) - assignments.length, unknown }
}
