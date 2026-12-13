import type { KernelShape } from '@notrecode/kernel'
import { Context, Effect, Option, Ref } from 'effect'
import type { MountedApp } from './server.ts'

/** Builds the peer-facing app once the kernel exists; the federation built-in registers one at boot. */
export type FederationAppFactory = (kernel: KernelShape) => MountedApp

/**
 * Where the federation built-in hands its app to the server profile. Provided by the runtime unconditionally (an empty
 * ref costs nothing), written by the built-in's setup, read when the server binds its address; a local profile leaves it
 * empty and simply holds the installation identity.
 */
export class FederationMount extends Context.Service<FederationMount, Ref.Ref<Option.Option<FederationAppFactory>>>()('notrecode/runtime/FederationMount') {}

export const makeFederationMount = Effect.gen(function* () {
  const current = yield* Ref.make<Option.Option<FederationAppFactory>>(Option.none())

  return FederationMount.of(current)
})
