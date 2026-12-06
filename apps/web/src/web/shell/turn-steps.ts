import { agentEvents, isAgentProgress, type AgentEvent } from '@maocode/agent-loop/contracts'
import { type RunEvent, RunStates, runsWatch } from '@maocode/runs/contracts'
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

/**
 * The step an answered approval is (multiplayer M6): the run's lifecycle says it the moment anyone decides, while the
 * turn's own next step may be a long tool call away, so a row never reads "Waiting for you" after the decision.
 * `undefined` for a lifecycle change nobody answered, or for a run no turn on this page named.
 */
export const answeredStepOf = (entry: RunEvent, threadOf: (runId: string) => string | undefined): TurnStep | undefined => {
  const threadId = threadOf(entry.runId)
  const event = entry.event
  if (threadId === undefined || event._tag !== 'Lifecycle' || event.answered === undefined) return undefined
  const state = event.state
  return { threadId, state: RunStates.isTerminal(state) ? null : state === 'waitingApproval' ? 'waiting' : 'running', refresh: false }
}

/**
 * The page's turn steps (`@maocode/web-plugin/page-sources`), read from `agent.events` once a view follows them, and the
 * approvals answered on the runs those turns named.
 */
export const turnSteps = Stream.unwrap(
  KernelClient.use(client =>
    Effect.sync(() => {
      const threads = new Map<string, string>()
      const turns = client.stream(agentEvents, {}).pipe(
        Stream.filter(isAgentProgress),
        Stream.map(delivery => {
          threads.set(delivery.event.runId, delivery.event.threadId)
          return turnStepOf(delivery.event)
        }),
      )
      const answers = client.stream(runsWatch, { fromNow: true }).pipe(
        Stream.map(entry => answeredStepOf(entry, runId => threads.get(runId))),
        Stream.filter((step): step is TurnStep => step !== undefined),
      )
      return Stream.merge(turns, answers)
    }),
  ),
)
