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
 * The step a run's lifecycle is for a turn this page named. A run that ended leaves its row idle and reads the facts
 * again: a stopped or failed turn publishes no `TurnFinished`, and a row kept reading "Thinking" until a reload. An
 * answered approval (multiplayer M6) moves the row the moment anyone decides, while the turn's own next step may be a
 * long tool call away. `undefined` for any other lifecycle change, or for a run no turn on this page named.
 */
export const lifecycleStepOf = (entry: RunEvent, threadOf: (runId: string) => string | undefined): TurnStep | undefined => {
  const threadId = threadOf(entry.runId)
  const event = entry.event
  if (threadId === undefined || event._tag !== 'Lifecycle') return undefined
  if (RunStates.isTerminal(event.state)) return { threadId, state: null, refresh: true }
  if (event.answered === undefined) return undefined
  return { threadId, state: event.state === 'waitingApproval' ? 'waiting' : 'running', refresh: false }
}

/**
 * The page's turn steps (`@maocode/web-plugin/page-sources`), read from `agent.events` once a view follows them, and the
 * lifecycle of the runs those turns named: an answered approval, and the end of the run.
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
        Stream.map(entry => lifecycleStepOf(entry, runId => threads.get(runId))),
        Stream.filter((step): step is TurnStep => step !== undefined),
      )
      return Stream.merge(turns, answers)
    }),
  ),
)
