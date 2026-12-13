import { type WebAppFactory, WebAppMount, type WebCredentials } from '@notrecode/runtime-contracts/services'
import { Effect, Option, Ref } from 'effect'

export const makeWebAppMount = Effect.gen(function* () {
  const app = yield* Ref.make<Option.Option<WebAppFactory>>(Option.none())
  const signIn = yield* Ref.make<Option.Option<WebAppFactory>>(Option.none())
  const credentials = yield* Ref.make<Option.Option<WebCredentials>>(Option.none())
  const address = yield* Ref.make<Option.Option<string>>(Option.none())

  return WebAppMount.of({ app, signIn, credentials, address })
})
