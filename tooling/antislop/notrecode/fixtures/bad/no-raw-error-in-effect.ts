import { Effect } from 'effect'

export const failing = Effect.gen(function* () {
  return yield* Effect.fail(new Error('boom'))
})
