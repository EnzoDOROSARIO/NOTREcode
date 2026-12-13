import type { KernelShape } from '@notrecode/kernel/kernel-service'
import type { Participant } from '@notrecode/kernel/invocation'
import type { Effect, Layer, Schema, Scope } from 'effect'
import type { HttpServerRequest, HttpServerResponse } from 'effect/http'
import type { Authenticate } from './authenticate.ts'

/** An HTTP app served beside the transport on the same address, path-split before the transport sees the request. */
export type MountedApp = Effect.Effect<HttpServerResponse.HttpServerResponse, unknown, HttpServerRequest.HttpServerRequest | Scope.Scope>

export interface MountedRoute {
  /** Requests whose path starts with this prefix go to `app`; everything else is the transport. */
  readonly prefix: string
  readonly app: MountedApp
}

/** A plugin's `plugins.builtin.<id>` entry as written: the plugin decodes its own `config`. */
export interface HttpMountEntry {
  readonly enabled?: boolean | undefined
  readonly config?: Schema.Json | undefined
}

/** What the server hands a plugin's mount module each time it applies a configuration. */
export interface HttpMountContext {
  readonly kernel: KernelShape
  /** The prefix the plugin's manifest declares (`notrecode.mounts[].prefix`); its config may move it. */
  readonly prefix: `/${string}`
  readonly entry: HttpMountEntry | undefined
  /** The installation's participant: who a request acts for when its credential names nobody else. */
  readonly participant: Participant
  /** The server's own token check, for a route that authenticates like the transport (`server.tokens`, browser sessions). */
  readonly authenticate: Layer.Layer<Authenticate>
  /** A `secret:ALIAS` reference resolved server-side; `undefined` when it is unset or unreadable. */
  readonly resolveSecret: (reference: string) => Effect.Effect<string | undefined>
}

/**
 * The export a module named in `notrecode.mounts` declares: the route to serve, or `undefined` when the plugin's settings
 * turn it off. Built in the server's scope, so an app holding sessions lives as long as the server.
 */
export type HttpMount = (context: HttpMountContext) => Effect.Effect<MountedRoute | undefined, never, Scope.Scope>

export interface HttpMountModule {
  readonly httpMount: HttpMount
}
