import type { ConnectOptions as TransportConnectOptions } from '@notrecode/transport/client'
import { Effect, Exit, type Layer, Scope } from 'effect'
import { Socket } from 'effect/socket'
import { makeClient, type NotrecodeClient, runPromise } from './client.ts'
import { remoteConnection } from './connection.ts'

export { type NotrecodeClient, makeClient, runPromise } from './client.ts'
export { type ChatEvent, chatEffect, type ChatOptions, type ChatResult } from './chat.ts'
export { type Connection, remoteConnection } from './connection.ts'
export * from './errors.ts'
export type { OperationRegistry } from './registry.ts'
export { surfaces, type Surfaces } from './surfaces.ts'

export interface ConnectOptions extends TransportConnectOptions {
  /** The WebSocket implementation. Default: the global `WebSocket` (browsers, Node 22+, Bun, workerd). */
  readonly webSocket?: Layer.Layer<Socket.WebSocketConstructor>
}

/** `http(s)://` is accepted for the server's address and dialled as `ws(s)://`. */
const webSocketUrl = (url: string) => url.replace(/^http(s?):\/\//u, 'ws$1://')

/**
 * Connects to a NOTREcode server (`notre serve`) with a token from its `server.tokens`. Resolves once the server accepted
 * the token; rejects with `Unauthenticated` (token refused) or `Disconnected` (unreachable). Browser-safe.
 */
export const connect = (url: string, options: ConnectOptions): Promise<NotrecodeClient> =>
  runPromise(
    Effect.gen(function* () {
      const scope = yield* Scope.make()
      const connection = yield* remoteConnection(webSocketUrl(url), options).pipe(
        Effect.provideService(Scope.Scope, scope),
        Effect.provide(options.webSocket ?? Socket.layerWebSocketConstructorGlobal),
        Effect.onError(() => Scope.close(scope, Exit.void)),
      )

      return makeClient({ ...connection, close: Scope.close(scope, Exit.void) })
    }),
  )
