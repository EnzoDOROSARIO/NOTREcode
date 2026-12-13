import { type Channel, type Invocation, type Participant, withInvocation } from '@notrecode/kernel/invocation'
import type { Effect } from 'effect'
import { WallClock } from '@notrecode/runtime-contracts/wall-clock'

export interface LocalParticipantOptions {
  /** The installation's configured identity (`participant` in `config.json`, default `{ id: 'local', kind: 'human' }`). */
  readonly participant: Participant
  /** The project a local call acts on; `null` or omitted means no project scope. */
  readonly project?: string | null
  /** Defaults to a fresh id per call. */
  readonly correlationId?: string
  /**
   * The surface this process is (`cli` for a one-shot command): the calls it makes for the person carry it, so a record
   * they write (`runs`' `stoppedBy`) says where the call came from. Absent for work a process does on its own.
   */
  readonly channel?: Channel
}

/** The invocation a local (in-process) call runs as: the configured participant, scoped to the runtime's project. */
export const localInvocation = (options: LocalParticipantOptions): Invocation => {
  const base = {
    participant: options.participant,
    scope: options.project === undefined || options.project === null ? {} : { project: options.project },
    correlationId: options.correlationId ?? `local:${WallClock.randomId()}`,
  }
  return options.channel === undefined ? base : { ...base, channel: options.channel }
}

/**
 * Wraps a local kernel call with `CurrentInvocation`, so provenance (thread author, message author, memory scope,
 * approval mode) is the installation's configured participant rather than the kernel's `local` default. The runtime
 * applies it to its own boot work (recovery); entry points wrap the calls they make for the user.
 */
export const withLocalParticipant =
  (options: LocalParticipantOptions) =>
  <A, E, R>(effect: Effect.Effect<A, E, R>): Effect.Effect<A, E, R> =>
    withInvocation(localInvocation(options))(effect)
