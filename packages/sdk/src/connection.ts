import { InvalidInput } from '@notrecode/kernel/errors'
import { type Participant } from '@notrecode/kernel/invocation'
import { type GenerationInfo } from '@notrecode/kernel/kernel-service'
import { type OperationDef, type StreamKind, type UnaryKind } from '@notrecode/kernel/operation'
import { connect as connectTransport, type ConnectOptions, encodedOperation } from '@notrecode/transport/client'
import { Effect, Schema, type Scope, Stream } from 'effect'
import type { Socket } from 'effect/socket'
import { asEncodedCallError, type Disconnected, type EncodedCallError, type ProtocolError, type SdkError, type Unauthenticated } from './errors.ts'

/**
 * The Effect core both channels implement: typed calls with an operation definition, and calls by id with JSON in and
 * out (what generated wrappers and third-party operations use). Every effect is self-contained (no requirements).
 */
export interface Connection {
  readonly channel: 'local' | 'remote'
  /** Who calls run as: the token's participant remotely, the installation's configured participant locally. */
  readonly participant: Effect.Effect<Participant>
  readonly invoke: <I, O, E>(operation: OperationDef<I, O, E, UnaryKind>, input: NoInfer<I>) => Effect.Effect<O, E | SdkError>
  readonly stream: <I, O, E>(operation: OperationDef<I, O, E, StreamKind>, input: NoInfer<I>) => Stream.Stream<O, E | SdkError>
  readonly invokeEncoded: (operationId: string, input: Schema.Json) => Effect.Effect<Schema.Json, EncodedCallError>
  readonly streamEncoded: (operationId: string, input: Schema.Json) => Stream.Stream<Schema.Json, EncodedCallError>
  /**
   * The plugin generations this channel can see, for a long-lived surface that re-reads its catalogs when plugins change
   * (and keeps its own state). Absent when the channel has no generation stream to follow.
   */
  readonly generations?: Stream.Stream<GenerationInfo> | undefined
  readonly close: Effect.Effect<void>
}

/** Checks a caller's value is JSON before it travels, failing like the kernel boundary would. */
export const decodeJsonInput = (operationId: string, input: unknown) =>
  Schema.decodeUnknownEffect(Schema.Json)(input).pipe(
    Effect.mapError(
      error =>
        new InvalidInput({
          operationId,
          by: 'sdk',
          message: error.message,
          hint: 'Pass a JSON value (no functions, symbols, bigints or cycles) as the input.',
        }),
    ),
  )

/** The remote channel: one authenticated, auto-reconnecting `@notrecode/transport` connection. Closing the scope disconnects. */
export const remoteConnection = (
  url: string,
  options: ConnectOptions,
): Effect.Effect<Connection, Disconnected | Unauthenticated | ProtocolError, Scope.Scope | Socket.WebSocketConstructor> =>
  Effect.map(connectTransport(url, options), client => ({
    channel: 'remote',
    participant: Effect.succeed(client.participant),
    invoke: (operation, input) => client.invoke(operation, input),
    stream: (operation, input) => client.stream(operation, input),
    invokeEncoded: (operationId, input) => client.invoke(encodedOperation(operationId, 'query'), input).pipe(Effect.mapError(asEncodedCallError(operationId))),
    streamEncoded: (operationId, input) =>
      client.stream(encodedOperation(operationId, 'subscription'), input).pipe(Stream.mapError(asEncodedCallError(operationId))),
    generations: client.generations,
    close: Effect.void,
  }))
