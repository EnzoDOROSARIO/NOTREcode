import type { Connection } from '@notrecode/sdk/client'
import { Effect, Schema, Stream } from 'effect'

/**
 * Why the target of a lazy connection could not be opened: what the connect refused with, and the fix in the person's
 * words. The same shape as the `server_unreachable` exit a CLI command fails with, so a caller that prints `hint` (the
 * SDK's `errorHint` does) always has a next step.
 */
export class TuiConnectFailed extends Schema.TaggedError<TuiConnectFailed>()('TuiConnectFailed', {
  message: Schema.String,
  hint: Schema.String,
}) {}

/**
 * A connection whose target loads on the first call, so the loop draws and takes keys before the runtime (or the socket)
 * exists. `load` runs once, on the first member a screen touches, and every member waits for it.
 *
 * A load that fails is that first call's failure, not a defect: the loop stays in raw mode and reports it with its hint.
 */
export const lazyConnection = (options: { readonly channel: 'local' | 'remote'; readonly load: Effect.Effect<Connection, TuiConnectFailed> }): Connection => {
  // SAFETY: `load` fails with `TuiConnectFailed` before any member's own call starts, so every member's channel carries
  // it at runtime and `errorHint` reads its `hint` like any other error; the SDK's `Connection` type has no room for it.
  // The narrowing is the type's, not the run's: a member that cannot open its target still fails with that error.
  const loaded = Effect.runSync(Effect.cached(options.load)) as Effect.Effect<Connection>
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
