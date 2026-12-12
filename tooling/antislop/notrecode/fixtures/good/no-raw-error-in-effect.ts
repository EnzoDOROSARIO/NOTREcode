import { Effect, Schema } from 'effect'

class Broken extends Schema.TaggedError<Broken>()('Broken', { message: Schema.String, hint: Schema.String }) {}

export const failing = Effect.gen(function* () {
  return yield* Effect.fail(new Broken({ message: 'boom', hint: 'retry' }))
})
export const parsed = Effect.try({ try: () => { if (Math.random() > 2) throw new Error('impossible'); return 1 }, catch: error => new Broken({ message: String(error), hint: 'retry' }) })
