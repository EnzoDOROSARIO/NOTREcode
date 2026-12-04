import { agentEvents, isAgentProgress, type AgentEvent } from '@maocode/agent-loop/contracts'
import { KernelClient } from '@maocode/web-plugin/client'
import type { TurnStep } from '@maocode/web-plugin/page-sources'
import { Effect, Stream } from 'effect'

/** What one `agent.events` step says a thread is doing: a turn that ended is idle again, one parked on an approval waits. */
const stateOf = (event: AgentEvent): TurnStep['state'] => (event._tag === 'TurnFinished' ? null : event._tag === 'ApprovalNeeded' ? 'waiting' : 'running')

/**
 * Whether a step changes the thread list itself: a thread is created before its run starts, so the first step of a turn
 * lists it while it runs; a finished turn also moves its age and order. Other steps change nothing the list shows.
 */
const refreshes = (event: AgentEvent): boolean => event._tag === 'TurnFinished' || (event._tag === 'StepStarted' && event.step === 1)

/** One `agent.events` step as the thread list reads it. */
export const turnStepOf = (event: AgentEvent): TurnStep => ({ threadId: event.threadId, state: stateOf(event), refresh: refreshes(event) })

/** The page's turn steps (`@maocode/web-plugin/page-sources`), read from `agent.events` once a view follows them. */
export const turnSteps = Stream.unwrap(KernelClient.use(client => Effect.succeed(client.stream(agentEvents, {})))).pipe(
  Stream.filter(isAgentProgress),
  Stream.map(delivery => turnStepOf(delivery.event)),
)
