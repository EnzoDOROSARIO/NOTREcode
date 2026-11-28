import type { Participant } from '@maocode/kernel'
import { NotificationKinds, type NotificationKind } from '@maocode/runtime-contracts/notifications'
import { Schema } from 'effect'

/** The producer identity an external agent's terminal notification is published under. */
export const agentRuntimesProducer: Participant = { id: 'agent-runtimes', kind: 'service' }

/**
 * A CLI agent asked for attention with a terminal escape (OSC 9/99/777) while it ran a turn. The payload names the agent
 * and which escape of the turn it was, so a re-read cannot become a second row; never the output around it. It is its own
 * kind rather than the processes or shell one, because the subject is the agent and its thread, and a kind is declared by
 * exactly one producer.
 */
export const agentOscKind = NotificationKinds.define({
  id: 'agent.osc',
  version: 1,
  producer: 'agent-runtimes',
  severity: 'info',
  payload: Schema.Struct({
    agent: Schema.String.check(Schema.isMaxLength(200)),
    index: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
  }),
})

/** The kinds this producer owns, as a center registers them when it is composed with a runtime. */
export const agentRuntimeNotificationKinds: ReadonlyArray<{
  readonly kind: NotificationKind<unknown>
  readonly owner: { readonly id: string; readonly kind: Participant['kind']; readonly installation: string | null }
}> = [{ kind: agentOscKind, owner: { ...agentRuntimesProducer, installation: null } }]

/** One escape of one turn is one notice: the same agent's nth escape resolves to the same key. */
export const agentOscDedupeKey = (input: { readonly agent: string; readonly index: number }): string => `agent.osc:${input.agent}:${input.index}`.slice(0, 400)

/** What one terminal notification from an external agent says, and who reads it. */
export interface AgentOsc {
  /** The agent the escape came from, as `agent.external` names it. */
  readonly agent: string
  readonly thread: string
  /** The human the turn runs for, by id: the audience a center resolves to that person. */
  readonly recipient: { readonly id: string }
  /** Which escape of this turn it is. */
  readonly index: number
  readonly title: string
  readonly body: string
}
