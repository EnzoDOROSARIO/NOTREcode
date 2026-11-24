import { Effect } from 'effect'

export const load = Effect.fn('thing load')(function* (id: string) {
  return yield* Effect.succeed(id)
})
