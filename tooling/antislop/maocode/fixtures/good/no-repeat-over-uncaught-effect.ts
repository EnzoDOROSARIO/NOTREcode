import { Effect } from 'effect'

export const poll = Effect.tryPromise(() => fetch('https://example.test')).pipe(Effect.ignore, Effect.forever)
