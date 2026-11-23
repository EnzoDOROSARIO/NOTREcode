import type { Effect, Schema, Stream } from 'effect'

export type UnaryKind = 'query' | 'mutation'
export type StreamKind = 'stream' | 'subscription'
export type Kind = UnaryKind | StreamKind

export interface OperationDef<I, O, E, K extends Kind> {
  readonly id: string
  readonly kind: K
  /** Bump when the contract or its default behavior changes; part of the plan identity durable runs pin. */
  readonly version?: string
  readonly description?: string
  readonly input: Schema.Codec<I, unknown>
  readonly output: Schema.Codec<O, unknown>
  readonly error?: Schema.Codec<E, unknown>
  /** Static dispatch key (e.g. a tool name). Contributions can match on it without evaluating predicates. */
  readonly matchKey?: (input: I) => string
  readonly onGenerationChange?: 'keep' | 'restart'
}

// oxlint-disable-next-line typescript/no-explicit-any -- heterogeneous registry of operation contracts
export type AnyOperation = OperationDef<any, any, any, Kind>

export const defineOperation = <I, O, E = never, K extends Kind = Kind>(def: OperationDef<I, O, E, K>): OperationDef<I, O, E, K> => def

/** What an implementation, decorator or caller produces: an Effect for unary kinds, a Stream for streaming kinds. */
export type RunOf<K extends Kind, O, E, R> = K extends UnaryKind ? Effect.Effect<O, E, R> : Stream.Stream<O, E, R>

export const isStreaming = (kind: Kind): kind is StreamKind => kind === 'stream' || kind === 'subscription'

// oxlint-disable-next-line typescript/no-explicit-any -- narrows the erased registry type for transports
export const isUnaryOperation = (operation: AnyOperation): operation is OperationDef<any, any, any, UnaryKind> => !isStreaming(operation.kind)

// oxlint-disable-next-line typescript/no-explicit-any -- narrows the erased registry type for transports
export const isStreamingOperation = (operation: AnyOperation): operation is OperationDef<any, any, any, StreamKind> => isStreaming(operation.kind)
