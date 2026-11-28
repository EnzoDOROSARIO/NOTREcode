import type { AgentEvent } from '@maocode/agent-loop/contracts'

/**
 * Whether an agent event should make the sidebar read its first page again. A thread is created before its run starts,
 * so the first step of a turn lists it while it runs; a finished turn also refreshes the age and order. Other steps
 * change nothing the list shows.
 */
export const refreshesOn = (event: AgentEvent): boolean => event._tag === 'TurnFinished' || (event._tag === 'StepStarted' && event.step === 1)
