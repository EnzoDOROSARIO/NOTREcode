import { Effect } from 'effect'

/** Stub for the failing-first test: it lands nothing, writes nothing and claims nothing. */
export const drain = (_options: object) =>
  Effect.succeed({ planned: [] as ReadonlyArray<string>, members: [], remaining: [] as ReadonlyArray<string>, written: false })
