import { type AgentOsc, agentOscDedupeKey, agentOscKind, agentRuntimesProducer } from '@maocode/agent-runtime-contracts'
import { CallerGrant, type Kernel, withInvocation } from '@maocode/kernel'
import { NotificationKinds, type NotificationSubject, type PublishReceipt } from '@maocode/runtime-contracts/notifications'
import { Clock, Effect } from 'effect'

export { agentOscDedupeKey, agentOscKind, agentRuntimeNotificationKinds } from '@maocode/agent-runtime-contracts'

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
