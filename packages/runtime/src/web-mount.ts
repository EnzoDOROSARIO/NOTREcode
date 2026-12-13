import type { KernelShape } from '@notrecode/kernel'
import type { Authenticated } from '@notrecode/transport'
import { Context, Effect, Option, Ref } from 'effect'
import type { MountedApp } from './server.ts'

/** The session a browser token names, `None` when it is unknown, revoked or expired (the `web-auth` built-in's resolver). */
export type WebCredentials = (token: string) => Effect.Effect<Option.Option<Authenticated>>

/**
 * Builds the served page once the kernel exists: a plugin's setup runs before the kernel service does, so the built-in
 * registers a factory and the server hands it the kernel it already holds (`FederationAppFactory`'s shape).
 */
export type WebAppFactory = (kernel: KernelShape) => MountedApp

/**
 * Where the `web-app` and `web-auth` built-ins hand the served UI to the server profile: the page factory (web-app), the
 * sign-in endpoints and the resolver the transport asks after `server.tokens` misses (web-auth), and the address the
 * server actually bound (which `web.login` turns into a link origin). Provided by the runtime unconditionally (empty refs
 * cost nothing), written by the built-ins' setup, read per request; a profile without them leaves them empty.
 */
export interface WebAppMountShape {
  readonly app: Ref.Ref<Option.Option<WebAppFactory>>
  /** `POST /web/login`, `/web/request` and `/web/request/status`: the page's way to sign in. */
  readonly signIn: Ref.Ref<Option.Option<WebAppFactory>>
  readonly credentials: Ref.Ref<Option.Option<WebCredentials>>
  /** `host:port` of the bound address; `None` before the server binds, or when it bound a wildcard host. */
  readonly address: Ref.Ref<Option.Option<string>>
}

export class WebAppMount extends Context.Service<WebAppMount, WebAppMountShape>()('notrecode/runtime/WebAppMount') {}

export const makeWebAppMount = Effect.gen(function* () {
  const app = yield* Ref.make<Option.Option<WebAppFactory>>(Option.none())
  const signIn = yield* Ref.make<Option.Option<WebAppFactory>>(Option.none())
  const credentials = yield* Ref.make<Option.Option<WebCredentials>>(Option.none())
  const address = yield* Ref.make<Option.Option<string>>(Option.none())

  return WebAppMount.of({ app, signIn, credentials, address })
})
