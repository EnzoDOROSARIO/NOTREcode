import type { Connection } from '@maocode/sdk/client'
import { Effect, Stream } from 'effect'

/**
 * A connection whose target loads on the first call, so the loop draws and takes keys before the runtime (or the socket)
 * exists. `load` runs once, on the first member a screen touches, and every member waits for it.
 */
export const lazyConnection = (options: { readonly channel: 'local' | 'remote'; readonly load: Effect.Effect<Connection> }): Connection => {
  const loaded = Effect.runSync(Effect.cached(options.load))
  return {
    channel: options.channel,
    participant: Effect.flatMap(loaded, connection => connection.participant),
    invoke: (operation, input) => Effect.flatMap(loaded, connection => connection.invoke(operation, input)),
    stream: (operation, input) => Stream.unwrap(Effect.map(loaded, connection => connection.stream(operation, input))),
    invokeEncoded: (operationId, input) => Effect.flatMap(loaded, connection => connection.invokeEncoded(operationId, input)),
    streamEncoded: (operationId, input) => Stream.unwrap(Effect.map(loaded, connection => connection.streamEncoded(operationId, input))),
    close: Effect.flatMap(loaded, connection => connection.close),
  }
}
