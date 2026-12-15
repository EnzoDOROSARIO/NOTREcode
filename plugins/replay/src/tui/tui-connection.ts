import type { InvokeError, WireError } from '@notrecode/kernel/errors'
import type { Participant } from '@notrecode/kernel/invocation'
import type { GenerationInfo } from '@notrecode/kernel/kernel-service'
import type { OperationDef, StreamKind, UnaryKind } from '@notrecode/kernel/operation'
import type { Disconnected, ProtocolError, Unauthenticated } from '@notrecode/transport/client'
import type { Effect, Schema, Stream } from 'effect'

/**
 * The connection a TUI session calls, as the SDK's `Connection` declares it: a recording wraps the live one and a replay
 * serves an archive as one. Named here, member for member, because the SDK depends on the runtime that lists this plugin;
 * the TUI loop receives it opaque (`TuiLoop`, `@notrecode/cli-plugin/tui`) and the CLI checks it at the seam.
 */
export type EncodedCallError = WireError | Disconnected | Unauthenticated | ProtocolError

type CallError = InvokeError | Disconnected | Unauthenticated | ProtocolError

export interface TuiConnection {
  readonly channel: 'local' | 'remote'
  readonly participant: Effect.Effect<Participant>
  readonly invoke: <I, O, E>(operation: OperationDef<I, O, E, UnaryKind>, input: NoInfer<I>) => Effect.Effect<O, E | CallError>
  readonly stream: <I, O, E>(operation: OperationDef<I, O, E, StreamKind>, input: NoInfer<I>) => Stream.Stream<O, E | CallError>
  readonly invokeEncoded: (operationId: string, input: Schema.Json) => Effect.Effect<Schema.Json, EncodedCallError>
  readonly streamEncoded: (operationId: string, input: Schema.Json) => Stream.Stream<Schema.Json, EncodedCallError>
  readonly generations?: Stream.Stream<GenerationInfo> | undefined
  readonly close: Effect.Effect<void>
}
