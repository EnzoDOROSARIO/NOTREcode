import { type AgentOsc, agentOscDedupeKey, agentOscKind, agentRuntimesProducer } from '@notrecode/agent-runtime-contracts/notifications'
import { CallerGrant, withInvocation } from '@notrecode/kernel/invocation'
import { type Kernel } from '@notrecode/kernel/kernel-service'
import { NotificationKinds, type NotificationSubject, notificationText, type PublishReceipt } from '@notrecode/runtime-contracts/notifications'
import { Clock, Effect } from 'effect'

export { agentOscDedupeKey, agentOscKind, agentRuntimeNotificationKinds } from '@notrecode/agent-runtime-contracts/notifications'

/**
 * One neutral event, published as the agent-runtimes producer: a center stores it if one is loaded, and nothing happens
 * when it is not. An escape without a title keeps its row readable with `agent <name>`, as the legacy bridge did.
 */
export const publishAgentOsc = (input: AgentOsc): Effect.Effect<PublishReceipt, never, Kernel> =>
  Effect.gen(function* () {
    const agent = input.agent.slice(0, 200)
    const { title, body } = notificationText({ fallback: `agent ${agent}`, title: input.title, body: input.body })
    const dedupeKey = agentOscDedupeKey({ execution: input.execution, index: input.index })
    const subject: NotificationSubject = { kind: 'agent', id: agent, thread: input.thread }
    return yield* NotificationKinds.publish({
      kind: agentOscKind,
      payload: { agent, index: input.index },
      audience: { _tag: 'Participant', participant: input.recipient.id },
      eventId: dedupeKey.slice(0, 200),
      dedupeKey,
      subject,
      title,
      body,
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
