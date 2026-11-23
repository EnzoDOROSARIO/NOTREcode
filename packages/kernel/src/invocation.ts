import { Context, Effect } from 'effect'

/** Authority order, highest first. Specificity is the reverse: `thread` is the most specific scope. */
export const scopeLevels = ['installation', 'org', 'user', 'project', 'thread'] as const
export type ScopeLevel = (typeof scopeLevels)[number]

export type ScopeChain = { readonly [Level in ScopeLevel]?: string }

export interface ScopeRef {
  readonly level: ScopeLevel
  readonly id: string
}

export type ParticipantKind = 'human' | 'agent' | 'bot' | 'service' | 'webhook' | 'mcp' | 'automation' | 'worker'

export interface Participant {
  readonly id: string
  readonly kind: ParticipantKind
  readonly installation?: string
  readonly onBehalfOf?: Participant
}

export interface Invocation {
  readonly participant: Participant
  readonly scope: ScopeChain
  readonly correlationId: string
}

export const localParticipant: Participant = { id: 'local', kind: 'human' }

export const CurrentInvocation = Context.Reference<Invocation>('maocode/CurrentInvocation', {
  defaultValue: () => ({ participant: localParticipant, scope: {}, correlationId: 'local' }),
})

export const withInvocation =
  (invocation: Invocation) =>
  <A, E, R>(effect: Effect.Effect<A, E, R>): Effect.Effect<A, E, R> =>
    Effect.provideService(effect, CurrentInvocation, invocation)

export const authorityRank = (level: ScopeLevel): number => scopeLevels.indexOf(level)
