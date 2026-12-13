import type { ExternalEvent } from '@notrecode/agent-runtime-contracts/events'

/**
 * A line's events without the parts its protocol could not read (`Unhandled`, a newer CLI's addition), and whether it had
 * any: the process reader hands the rest on and counts the line in `unhandledLines`, so drift is seen, never silent.
 */
export const readableEvents = (events: ReadonlyArray<ExternalEvent>) => {
  const readable = events.filter(event => event._tag !== 'Unhandled')
  return { readable, unhandled: readable.length < events.length }
}
