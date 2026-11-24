import { Effect } from 'effect'

export const traced = Effect.succeed(1).pipe(Effect.withSpan('thing load'))
