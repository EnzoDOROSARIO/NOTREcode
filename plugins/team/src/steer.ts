import { Visibility } from './visibility.ts'

/**
 * Time-boxed steering for a team, as an alias over membership: a team steer ask is a `threads.request` of kind `steer`,
 * a manager answers it with `threads.decide`, and the grant that follows is a `threads.share` carrying an `until`. No
 * team-side steer table exists, so `team.steer.*` names resolve to these operations and nothing here decides access.
 */

/** How long a granted ask lasts when it does not say, and the longest anyone may ask for. */
export const steerMinutes = { default: 60, max: 7 * 24 * 60 } as const

/**
 * The rights a granted steer ask carries: read, queue and steer, the same preset the `steerable` level shares. Approving
 * runs is never among them (the owner's decision), and a grant that let somebody prompt without reading would be unusable.
 */
export const steerRights = Visibility.rights('steerable')

/** The `threads.request` input one teammate's ask to steer becomes. */
export const steerAsk = (options: { readonly thread: string; readonly minutes?: number | undefined; readonly note?: string | undefined }) => ({
  thread: options.thread,
  kind: 'steer' as const,
  minutes: Math.min(options.minutes ?? steerMinutes.default, steerMinutes.max),
  ...(options.note === undefined ? {} : { note: options.note }),
})

/**
 * The `threads.share` input that answers a request with yes: the deadline is the minutes asked for, counted from the
 * decision, which is what makes the grant time-boxed rather than a standing level.
 */
export const steerShare = (options: { readonly participant: string; readonly now: number; readonly minutes: number }) => ({
  with: options.participant,
  rights: steerRights,
  until: options.now + Math.min(options.minutes, steerMinutes.max) * 60_000,
})

/** The operation each `team.steer.*` call resolves to, so a team client names membership's own operations. */
export const steerAlias = {
  ask: 'threads.request',
  pending: 'threads.requests',
  decide: 'threads.decide',
  share: 'threads.share',
} as const
