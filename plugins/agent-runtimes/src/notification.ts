import { CallerGrant, type Kernel, type Participant, withInvocation } from '@maocode/kernel'
import { type NotificationKind, NotificationKinds, type NotificationSubject, type PublishReceipt } from '@maocode/runtime-contracts/notifications'
import { Clock, Effect, Schema } from 'effect'

/** The producer identity an external agent's terminal notification is published under. */
const agentRuntimesProducer: Participant = { id: 'agent-runtimes', kind: 'service' }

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

/** The kind the center accepts from this producer, registered by whoever composes it with the center. */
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
  /** The human behind the turn the agent runs. */
  /** The human the turn runs for, by id: the audience a center resolves to that person. */
  readonly recipient: { readonly id: string }
  /** Which escape of this turn it is. */
  readonly index: number
  readonly title: string
  readonly body: string
}

/**
 * One neutral event, published as the agent-runtimes producer: a center stores it if one is loaded, and nothing happens
 * when it is not. An escape without a title keeps its row readable with `agent <name>`, as the legacy bridge did.
 */
export const publishAgentOsc = (input: AgentOsc): Effect.Effect<PublishReceipt, never, Kernel> =>
  Effect.gen(function* () {
    const agent = input.agent.slice(0, 200)
    const fallback = `agent ${agent}`
    const title = input.title.trim() === '' ? fallback : input.title.trim()
    const body = input.body.trim() === '' ? title : input.body.trim()
    const dedupeKey = agentOscDedupeKey({ agent, index: input.index })
    const subject: NotificationSubject = { kind: 'agent', id: agent, thread: input.thread }
    return yield* NotificationKinds.publish({
      kind: agentOscKind,
      payload: { agent, index: input.index },
      audience: { _tag: 'Participant', participant: input.recipient.id },
      eventId: dedupeKey.slice(0, 200),
      dedupeKey,
      subject,
      title: title.slice(0, 200),
      body: body.slice(0, 2_000),
      occurredAt: yield* Clock.currentTimeMillis,
    }).pipe(
      withInvocation({
        participant: agentRuntimesProducer,
        scope: { thread: input.thread },
        correlationId: `agent-notification:${agent}`,
      }),
      Effect.provideService(CallerGrant, undefined),
    )
  })
