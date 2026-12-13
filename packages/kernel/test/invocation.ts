import type { Channel, Invocation, Participant, ParticipantKind, ScopeChain } from '@notrecode/kernel/invocation'

/**
 * What a caller may set beyond its id: the scope it acts in, the correlation id a test asserts on, the installation a
 * paired device belongs to, the person an agent runs a turn for, and the surface the call arrived on.
 */
export interface CallerOptions {
  readonly scope?: ScopeChain
  readonly correlationId?: string
  readonly installation?: string
  readonly onBehalfOf?: Participant
  readonly channel?: Channel
}

/** Only the keys a caller set: `deepStrictEqual` reads an explicitly undefined key as a different participant. */
const participantOf = (id: string, kind: ParticipantKind, options: CallerOptions): Participant => {
  if (options.installation !== undefined && options.onBehalfOf !== undefined) {
    return { id, kind, installation: options.installation, onBehalfOf: options.onBehalfOf }
  }
  if (options.installation !== undefined) return { id, kind, installation: options.installation }
  if (options.onBehalfOf !== undefined) return { id, kind, onBehalfOf: options.onBehalfOf }
  return { id, kind }
}

const invocationOf = (id: string, kind: ParticipantKind, options: CallerOptions): Invocation => {
  const base = { participant: participantOf(id, kind, options), scope: options.scope ?? {}, correlationId: options.correlationId ?? `corr-${id}` }
  return options.channel === undefined ? base : { ...base, channel: options.channel }
}

/** A person calling: every fixture that is not an agent or a device. */
export const human = (id: string, options: CallerOptions = {}): Invocation => invocationOf(id, 'human', options)

/** An agent calling, on behalf of the person whose turn it runs when the test needs a delegation chain. */
export const agent = (id: string, options: CallerOptions = {}): Invocation => invocationOf(id, 'agent', options)
