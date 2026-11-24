import { Effect } from 'effect'

export const later = Effect.acquireRelease(
  Effect.sync(() => setTimeout(() => undefined, 10)),
  timer => Effect.sync(() => clearTimeout(timer)),
)
