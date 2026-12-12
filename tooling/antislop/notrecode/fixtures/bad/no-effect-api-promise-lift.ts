import { Effect } from 'effect'

export const lifted = Effect.promise(() => Effect.runPromise(Effect.succeed(1)))
