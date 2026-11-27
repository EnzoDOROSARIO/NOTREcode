import { type AnyOperation, InvalidInput, OperationFailed, type OperationDef, type Participant } from '@maocode/kernel'
import type { EncodedCallError } from '@maocode/sdk/client'
import { Effect, Ref, Schema, Stream } from 'effect'
import type { ReplayRecord } from './records.ts'

/**
 * The strict offline connection: it plays one validated archive through the same `Connection` a live kernel serves, so a
 * UI is driven by recorded answers and never by a kernel, socket, process or file. A call is checked against the next
 * expected record (operation, projected input, order) and its recorded result is delivered at its recorded position; a
 * missing, extra, reordered or mismatched record stops the replay with a divergence naming the seq and the field path
 * instead of falling back to live data (plan 3.1.2). The archive is read-only: nothing it contains is executed.
 */

const ReplayDivergenceKind = Schema.Literals(['missing', 'extra', 'mismatch', 'unexpected', 'exhausted'])

/**
 * A replay stopped because the recording and the run disagree. `seq` is the record involved (absent at the archive's
 * end), `path` the field that differs (`operation`, `input.threadId`, `call`, `kind`), and `expected`/`actual` name the
 * two sides by shape and name only, never by payload value.
 */
export class ReplayDivergence extends Schema.TaggedError<ReplayDivergence>()('ReplayDivergence', {
  kind: ReplayDivergenceKind,
  seq: Schema.optionalKey(Schema.Int),
  operation: Schema.String,
  path: Schema.String,
  expected: Schema.String,
  actual: Schema.String,
  hint: Schema.String,
}) {}

/** The inverse of `schema.Json`, for a divergence to name shapes without printing what a payload held. */
export const shapeOf = (value: unknown): string => {
  if (value === null) return 'null'
  if (Array.isArray(value)) return `array(${value.length})`
  return typeof value
}

/** The first paths at which two JSON values differ, deepest last; `[]` when they are equal. */
export const firstDifference = (options: {
  readonly path: string
  readonly expected: unknown
  readonly actual: unknown
}): { readonly path: string; readonly kind: 'missing' | 'type' | 'value' } | undefined => {
  const { path, expected, actual } = options
  if (shapeOf(expected) !== shapeOf(actual)) return { path, kind: 'type' }
  if (expected === null || actual === null || typeof expected !== 'object') return expected === actual ? undefined : { path, kind: 'value' }
  if (Array.isArray(expected) && Array.isArray(actual)) {
    if (expected.length !== actual.length) return { path: `${path}.length`, kind: 'value' }
    for (const [index, element] of expected.entries()) {
      const difference = firstDifference({ path: `${path}.${index}`, expected: element, actual: actual[index] })
      if (difference !== undefined) return difference
    }
    return undefined
  }
  if (Array.isArray(expected) || Array.isArray(actual)) return { path, kind: 'value' }
  const left = expected as Readonly<Record<string, unknown>>
  const right = actual as Readonly<Record<string, unknown>>
  for (const key of Object.keys(left)) {
    if (!(key in right)) return { path: `${path}.${key}`, kind: 'missing' }
    const difference = firstDifference({ path: `${path}.${key}`, expected: left[key], actual: right[key] })
    if (difference !== undefined) return difference
  }
  for (const key of Object.keys(right)) if (!(key in left)) return { path: `${path}.${key}`, kind: 'missing' }
  return undefined
}

export interface ReplayExpectation {
  /** The next record that is not a boundary, or `undefined` at the archive's end. */
  readonly peek: Effect.Effect<ReplayRecord | undefined>
  /** Records delivered so far, by call id: what a seek resets and a checkpoint must agree with. */
  readonly delivered: Effect.Effect<ReadonlyArray<ReplayRecord>>
}

export interface ReplayConnectionOptions {
  /** The sequenced records, in the order the codec validated. */
  readonly records: ReadonlyArray<ReplayRecord>
  /** Who this replay authenticates as: the recorded participant, so a UI's permission checks see the same actor. */
  readonly participant: Participant
  /**
   * The recorded operation contracts, by id. An operation the archive used but this build no longer defines is a
   * divergence (`unexpected`), never 'no such operation' from a kernel: a replay must name the drift.
   */
  readonly operations: ReadonlyArray<AnyOperation>
}

/**
 * The same surface a live kernel serves, plus the divergence a replay can fail with. `Connection` itself cannot carry
 * that error, so the replay states the union here and a caller switching a live session for a recording sees it.
 */
export type ReplayConnectionError = EncodedCallError | ReplayDivergence

export interface ReplayConnectionInterface {
  readonly channel: 'remote'
  readonly participant: Effect.Effect<Participant>
  readonly invoke: <I, O, E>(operation: OperationDef<I, O, E, 'query' | 'mutation'>, input: NoInfer<I>) => Effect.Effect<O, E | ReplayConnectionError>
  readonly stream: <I, O, E>(operation: OperationDef<I, O, E, 'stream' | 'subscription'>, input: NoInfer<I>) => Stream.Stream<O, E | ReplayConnectionError>
  readonly invokeEncoded: (operationId: string, input: Schema.Json) => Effect.Effect<unknown, ReplayConnectionError>
  readonly streamEncoded: (operationId: string, input: Schema.Json) => Stream.Stream<unknown, ReplayConnectionError>
  readonly close: Effect.Effect<void>
}

/** The archive, read strictly forward: each call consumes its records up to the result or the stream's end. */
export interface ReplayConnection {
  readonly connection: ReplayConnectionInterface
  readonly expectation: ReplayExpectation
  /** Rewinds to the first record: the player's seek-to-zero (a checkpoint is validated against this). */
  readonly seekToStart: Effect.Effect<void>
}

/**
 * Builds the offline connection over an archive. Every call starts by reading the next expected record, so the caller's
 * order is the archive's order: two concurrent identical calls carry distinct call ids because the archive holds two.
 */
export const replayConnection = (options: ReplayConnectionOptions): Effect.Effect<ReplayConnection> =>
  Effect.gen(function* () {
    const cursor = yield* Ref.make(0)
    const delivered = yield* Ref.make<ReadonlyArray<ReplayRecord>>([])
    const byId = new Map(options.operations.map(operation => [operation.id, operation]))
    const next = Effect.gen(function* () {
      const at = yield* Ref.get(cursor)
      const [record] = options.records.slice(at, at + 1)
      if (record === undefined) return undefined
      yield* Ref.update(cursor, current => current + 1)
      yield* Ref.update(delivered, records => [...records, record])
      return record
    })
    const peek = Effect.gen(function* () {
      const at = yield* Ref.get(cursor)
      return options.records[at]
    })
    const start = (index: number) =>
      Effect.gen(function* () {
        yield* Ref.set(cursor, index)
        yield* Ref.update(delivered, records => records.slice(0, index))
      })

    /** The divergence a call is stopped by, with the seq and the field path the plan promises. */
    const divergent = (fields: { readonly kind: ReplayDivergence['kind']; readonly seq?: number; readonly operation: string; readonly path: string; readonly expected: string; readonly actual: string }) =>
      new ReplayDivergence({
        ...fields,
        hint:
          fields.kind === 'exhausted'
            ? 'The recording ended before this call: it is incomplete for this run, so record the session again with the same steps.'
            : 'The replay reproduces a recording exactly: make the same action as the recording at this point, or re-record it.',
      })

    /** Reads the call record a call must start with, failing closed on a missing, extra or different one. */
    const expectCall = (operation: string, input: unknown) =>
      Effect.gen(function* () {
        const record = yield* next
        if (record === undefined) return yield* divergent({ kind: 'exhausted', operation, path: 'records', expected: operation, actual: 'end of recording' })
        if (record.kind !== 'call')
          return yield* divergent({ kind: 'extra', seq: record.seq, operation, path: 'kind', expected: `call ${operation}`, actual: record.kind })
        if (record.operation !== operation)
          return yield* divergent({ kind: 'mismatch', seq: record.seq, operation, path: 'operation', expected: record.operation, actual: operation })
        const difference = firstDifference({ path: 'input', expected: record.input, actual: input })
        if (difference !== undefined)
          return yield* divergent({
            kind: difference.kind === 'missing' ? 'missing' : 'mismatch',
            seq: record.seq,
            operation,
            path: difference.path,
            expected: record.kind,
            actual: shapeOf(input),
          })
        return record
      })

    /** The unary answer recorded for a call: a result or a wire error. */
    const expectUnary = (operation: string, call: string) =>
      Effect.gen(function* () {
        const record = yield* next
        if (record === undefined) return yield* divergent({ kind: 'exhausted', operation, path: 'records', expected: call, actual: 'end of recording' })
        if (record.kind === 'result' || record.kind === 'fail') {
          if (record.call !== call)
            return yield* divergent({ kind: 'mismatch', seq: record.seq, operation, path: 'call', expected: call, actual: record.call })
          return record
        }
        return yield* divergent({ kind: 'extra', seq: record.seq, operation, path: 'kind', expected: `result or fail for ${call}`, actual: record.kind })
      })

    const invokeEncoded = (operationId: string, input: Schema.Json) =>
      Effect.gen(function* () {
        const known = byId.get(operationId)
        if (known === undefined)
          return yield* divergent({
            kind: 'unexpected',
            operation: operationId,
            path: 'operation',
            expected: operationId,
            actual: [...byId.keys()].sort().join(', '),
          })
        const call = yield* expectCall(operationId, input)
        const record = yield* expectUnary(operationId, call.call)
        if (record.kind === 'fail') return yield* Effect.fail(wireError(operationId, record.error))
        const decoded = yield* decodeOutput(known, record.output)
        return decoded
      })

    const streamEncoded = (operationId: string, input: Schema.Json): Stream.Stream<unknown, ReplayConnectionError> =>
      Stream.unwrap(
        Effect.gen(function* () {
          const known = byId.get(operationId)
          if (known === undefined)
            return Stream.fail(
              yield* divergent({ kind: 'unexpected', operation: operationId, path: 'operation', expected: operationId, actual: [...byId.keys()].sort().join(', ') }),
            )
          const call = yield* expectCall(operationId, input)
          return streamItems(operationId, call.call)
        }),
      )

    /** Items in the archive's order up to the recorded end; an interruption of the consumer is a recorded cancel. */
    const streamItems = (operationId: string, call: string): Stream.Stream<unknown, ReplayConnectionError> =>
      Stream.fromEffectRepeat(
        Effect.gen(function* () {
          const record = yield* next
          if (record === undefined)
            return yield* divergent({ kind: 'exhausted', operation: operationId, path: 'records', expected: call, actual: 'end of recording' })
          if (record.kind === 'item') {
            if (record.call !== call)
              return yield* divergent({ kind: 'mismatch', seq: record.seq, operation: operationId, path: 'call', expected: call, actual: record.call })
            return { _tag: 'item' as const, item: record.item }
          }
          if (record.kind === 'end' || record.kind === 'cancel') return { _tag: 'end' as const, record }
          return yield* divergent({ kind: 'extra', seq: record.seq, operation: operationId, path: 'kind', expected: `item, end or cancel for ${call}`, actual: record.kind })
        }),
      ).pipe(
        Stream.takeUntil(step => step._tag === 'end' && step.record.kind === 'end'),
        Stream.map(step => (step._tag === 'item' ? step.item : undefined)),
        Stream.filter(value => value !== undefined),
      )

    const connection: ReplayConnectionInterface = {
      channel: 'remote',
      participant: Effect.succeed(options.participant),
      invoke: (operation, input) => invokeEncoded(operation.id, Schema.is(Schema.Json)(input) ? input : null),
      stream: (operation, input) => streamEncoded(operation.id, Schema.is(Schema.Json)(input) ? input : null) as Stream.Stream<never, ReplayConnectionError>,
      invokeEncoded,
      streamEncoded,
      close: Effect.void,
    }

    return {
      connection,
      expectation: { peek, delivered: Ref.get(delivered) },
      seekToStart: start(0),
    }
  })

/** A recorded wire error, decoded by the same Schema a transport decodes with; an unknown shape is `OperationFailed`. */
const wireError = (operationId: string, recorded: Schema.Json): EncodedCallError =>
  Schema.is(OperationFailed)(recorded)
    ? recorded
    : Schema.is(InvalidInput)(recorded)
      ? recorded
      : new OperationFailed({ operationId, error: recorded })

const decodeOutput = <I, O, E, K extends 'query' | 'mutation' | 'stream' | 'subscription'>(operation: OperationDef<I, O, E, K>, recorded: Schema.Json) =>
  Schema.decodeUnknownEffect(operation.output)(recorded).pipe(
    Effect.mapError(() => new OperationFailed({ operationId: operation.id, error: recorded })),
  )

