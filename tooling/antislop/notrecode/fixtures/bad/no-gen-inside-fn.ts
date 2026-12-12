import { Effect } from 'effect'

export const load = Effect.fn('thing load')((id: string) => Effect.gen(function* () {
  return yield* Effect.succeed(id)
}))
