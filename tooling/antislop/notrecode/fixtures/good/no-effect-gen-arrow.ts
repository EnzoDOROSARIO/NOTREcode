import { Effect } from 'effect'

/** An inline callback keeps its arrow: only a named, module-level generator becomes `Effect.fn`. */
export const loadAll = (ids: ReadonlyArray<string>) => ids.map(id => Effect.gen(function* () {
  return yield* Effect.succeed(id)
}))

export const load = Effect.fn('thing load')(function* (id: string) {
  return yield* Effect.succeed(id)
})
