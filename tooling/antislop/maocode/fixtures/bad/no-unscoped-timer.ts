import { Effect } from 'effect'

export const later = Effect.sync(() => setTimeout(() => undefined, 10))
