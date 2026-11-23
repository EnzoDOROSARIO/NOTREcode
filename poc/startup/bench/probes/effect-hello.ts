import { Effect, Schema } from 'effect'

const Input = Schema.Struct({ name: Schema.String })
const program = Effect.gen(function* () {
  const input = yield* Schema.decodeUnknownEffect(Input)({ name: 'aot' })
  return `hello ${input.name}`
})
console.log(Effect.runSync(program))
