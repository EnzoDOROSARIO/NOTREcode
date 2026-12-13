import { type FederationAppFactory, FederationMount } from '@notrecode/runtime-contracts/services'
import { Effect, Option, Ref } from 'effect'

export const makeFederationMount = Effect.gen(function* () {
  const current = yield* Ref.make<Option.Option<FederationAppFactory>>(Option.none())

  return FederationMount.of(current)
})
