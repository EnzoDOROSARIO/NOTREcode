import { type Invocation, type Participant, withInvocation } from '@maocode/kernel'
import type { Effect } from 'effect'

export interface LocalParticipantOptions {
  /** The installation's configured identity (`participant` in `config.json`, default `{ id: 'local', kind: 'human' }`). */
  readonly participant: Participant
  /** The project a local call acts on; `null` or omitted means no project scope. */
  readonly project?: string | null
  /** Defaults to a fresh id per call. */
  readonly correlationId?: string
}

/** The invocation a local (in-process) call runs as: the configured participant, scoped to the runtime's project. */
export const localInvocation = (options: LocalParticipantOptions): Invocation => ({
  participant: options.participant,
  scope: options.project === undefined || options.project === null ? {} : { project: options.project },
  correlationId: options.correlationId ?? `local:${crypto.randomUUID()}`,
})

/**
 * Wraps a local kernel call with `CurrentInvocation`, so provenance (thread author, message author, memory scope,
 * approval mode) is the installation's configured participant rather than the kernel's `local` default. The runtime
 * applies it to its own boot work (recovery); entry points wrap the calls they make for the user.
 */
export const withLocalParticipant =
  (options: LocalParticipantOptions) =>
  <A, E, R>(effect: Effect.Effect<A, E, R>): Effect.Effect<A, E, R> =>
    withInvocation(localInvocation(options))(effect)
