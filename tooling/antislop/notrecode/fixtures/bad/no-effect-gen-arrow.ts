import { Effect } from 'effect'

export const load = (id: string) => Effect.gen(function* () {
  return yield* Effect.succeed(id)
})
