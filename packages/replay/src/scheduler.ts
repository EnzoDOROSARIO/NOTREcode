import { Codecs } from '@notrecode/kernel/codecs'
import { InvalidInput, OperationFailed, type WireError } from '@notrecode/kernel/errors'
import type { Participant } from '@notrecode/kernel/invocation'
import type { AnyOperation, OperationDef } from '@notrecode/kernel/operation'
import type { Disconnected, ProtocolError, Unauthenticated } from '@notrecode/transport/client'
import { Effect, Ref, Schema, Stream } from 'effect'
import type { ReplayRecord } from './records.ts'

/** What a call by id fails with, as `@notrecode/sdk` names it: the replay library sits below the SDK. */
type EncodedCallError = WireError | Disconnected | Unauthenticated | ProtocolError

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
const shapeOf = (value: Schema.Json | undefined): string => {
  if (value === null) return 'null'
  if (Array.isArray(value)) return `array(${value.length})`
  return typeof value
}

/** The first paths at which two JSON values differ, deepest last; `[]` when they are equal. */
const isJsonObject = (value: Schema.Json | undefined): value is { readonly [key: string]: Schema.Json } =>
  value !== null && typeof value === 'object' && !Array.isArray(value)

const firstDifferenceOf = (options: {
  readonly path: string
  readonly expected: Schema.Json | undefined
  readonly actual: Schema.Json | undefined
}): { readonly path: string; readonly kind: 'missing' | 'type' | 'value' } | undefined => {
  const { path, expected, actual } = options
  if (shapeOf(expected) !== shapeOf(actual)) return { path, kind: 'type' }
  if (expected === null || actual === null || typeof expected !== 'object') return expected === actual ? undefined : { path, kind: 'value' }
  if (Array.isArray(expected) && Array.isArray(actual)) {
    if (expected.length !== actual.length) return { path: `${path}.length`, kind: 'value' }
    for (const [index, element] of expected.entries()) {
      const difference = firstDifferenceOf({ path: `${path}.${index}`, expected: element, actual: actual[index] })
      if (difference !== undefined) return difference
    }
    return undefined
  }
  if (!isJsonObject(expected) || !isJsonObject(actual)) return { path, kind: 'value' }
  for (const key of Object.keys(expected)) {
    if (!Object.hasOwn(actual, key)) return { path: `${path}.${key}`, kind: 'missing' }
    const difference = firstDifferenceOf({ path: `${path}.${key}`, expected: expected[key], actual: actual[key] })
    if (difference !== undefined) return difference
  }
  for (const key of Object.keys(actual)) if (!Object.hasOwn(expected, key)) return { path: `${path}.${key}`, kind: 'missing' }
  return undefined
}

/**
 * A call's input without its `idempotencyKey`: the page makes a new one for every confirmed intent, so a recording's key
 * never matches the replay's, and the rest of the input is what says the replay took the recorded path.
 */
const withoutIntentKey = (input: Schema.Json | undefined): Schema.Json | undefined =>
  isJsonObject(input) && Object.hasOwn(input, 'idempotencyKey') ? Object.fromEntries(Object.entries(input).filter(([key]) => key !== 'idempotencyKey')) : input

/** A record that delivers something to a running stream, as opposed to the call that opened it. */
const isStreamDelivery = (record: ReplayRecord): record is StreamDelivery => record.kind === 'item' || record.kind === 'end' || record.kind === 'cancel'

type StreamDelivery = Extract<ReplayRecord, { readonly kind: 'item' | 'end' | 'cancel' }>

interface ReplayExpectation {
  /** The next record that is not a boundary, or `undefined` at the archive's end. */
  readonly peek: Effect.Effect<ReplayRecord | undefined>
  /** Records delivered so far, by call id: what a seek resets and a checkpoint must agree with. */
  readonly delivered: Effect.Effect<ReadonlyArray<ReplayRecord>>
}

interface ReplayConnectionOptions {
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
  readonly invokeEncoded: (operationId: string, input: Schema.Json) => Effect.Effect<Schema.Json, ReplayConnectionError>
  readonly streamEncoded: (operationId: string, input: Schema.Json) => Stream.Stream<Schema.Json, ReplayConnectionError>
  readonly close: Effect.Effect<void>
}

/** The archive, read strictly forward: each call consumes its records up to the result or the stream's end. */
interface ReplayConnection {
  readonly connection: ReplayConnectionInterface
  readonly expectation: ReplayExpectation
  /** Rewinds to the first record: the player's seek-to-zero (a checkpoint is validated against this). */
  readonly seekToStart: Effect.Effect<void>
}

/**
 * Builds the offline connection over an archive. Calls are claimed in the order the archive holds them (a call record is
 * consumed once, in step with the caller's own order), while stream items route by call id: two concurrent streams
 * interleave exactly as recorded, and neither has to finish before the other starts.
 */
export const replayConnection = (options: ReplayConnectionOptions): Effect.Effect<ReplayConnection> =>
  Effect.gen(function* () {
    const cursor = yield* Ref.make(0)
    const delivered = yield* Ref.make<ReadonlyArray<ReplayRecord>>([])
    const byId = new Map(options.operations.map(operation => [operation.id, operation]))
    /** Claims the next unconsumed record, once: the cursor only moves forward, so a later reader sees later records. */
    const next = Effect.gen(function* () {
      const at = yield* Ref.get(cursor)
      const [record] = options.records.slice(at, at + 1)
      if (record === undefined) return undefined
      yield* Ref.update(cursor, current => current + 1)
      yield* Ref.update(delivered, records => [...records, record])

      return record
    })
    /** The next record still unclaimed, for a player inspecting where the replay stands. */
    const peek = Effect.gen(function* () {
      const at = yield* Ref.get(cursor)

      return options.records[at]
    })

    /** The next record of a request, in the archive's monotonic order: items of running streams are skipped. */
    const nextCallRecord = Effect.gen(function* () {
      for (;;) {
        const record = yield* next
        if (record === undefined || record.kind === 'call') return record
      }
    })

    /**
     * The next unary answer: a result or a failure, stepping only over the deliveries (items, ends, cancels) of streams
     * still running.
     */
    const nextUnaryRecord = Effect.gen(function* () {
      for (;;) {
        const record = yield* next
        if (record === undefined || !isStreamDelivery(record)) return record
      }
    })

    const start = (index: number) =>
      Effect.gen(function* () {
        yield* Ref.set(cursor, index)
        yield* Ref.update(delivered, records => records.slice(0, index))
      })

    /** The divergence a call is stopped by, with the seq and the field path the plan promises. */
    const divergent = (fields: {
      readonly kind: ReplayDivergence['kind']
      readonly seq?: number
      readonly operation: string
      readonly path: string
      readonly expected: string
      readonly actual: string
    }) =>
      new ReplayDivergence({
        ...fields,
        hint:
          fields.kind === 'exhausted'
            ? 'The recording ended before this call: it is incomplete for this run, so record the session again with the same steps.'
            : 'The replay reproduces a recording exactly: make the same action as the recording at this point, or re-record it.',
      })

    /**
     * Reads the call record a call must start with. Only `call` records are claimed here: a concurrent stream's items sit
     * between requests in the archive, and they belong to that stream, so a request steps over them.
     */
    const expectCall = (operation: string, input: Schema.Json) =>
      Effect.gen(function* () {
        const record = yield* nextCallRecord
        if (record === undefined) return yield* divergent({ kind: 'exhausted', operation, path: 'records', expected: operation, actual: 'end of recording' })
        if (record.kind !== 'call')
          return yield* divergent({ kind: 'extra', seq: record.seq, operation, path: 'kind', expected: `call ${operation}`, actual: record.kind })
        if (record.operation !== operation)
          return yield* divergent({ kind: 'mismatch', seq: record.seq, operation, path: 'operation', expected: record.operation, actual: operation })
        const difference = firstDifferenceOf({ path: 'input', expected: withoutIntentKey(record.input), actual: withoutIntentKey(input) })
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

    /** The unary answer recorded for a call: a result or a wire error, again stepping over other calls' stream items. */
    const expectUnary = (operation: string, call: string) =>
      Effect.gen(function* () {
        const record = yield* nextUnaryRecord
        if (record === undefined) return yield* divergent({ kind: 'exhausted', operation, path: 'records', expected: call, actual: 'end of recording' })
        if (record.kind === 'result' || record.kind === 'fail') {
          if (record.call !== call) return yield* divergent({ kind: 'mismatch', seq: record.seq, operation, path: 'call', expected: call, actual: record.call })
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

        return record.output
      })

    const streamEncoded = (operationId: string, input: Schema.Json): Stream.Stream<Schema.Json, ReplayConnectionError> =>
      Stream.unwrap(
        Effect.gen(function* () {
          const known = byId.get(operationId)
          if (known === undefined)
            return Stream.fail(
              yield* divergent({
                kind: 'unexpected',
                operation: operationId,
                path: 'operation',
                expected: operationId,
                actual: [...byId.keys()].sort().join(', '),
              }),
            )
          const call = yield* expectCall(operationId, input)

          return streamItems(operationId, call.call)
        }),
      )

    /**
     * The stream's own items, in recorded order, until its end. A stream reads by call id from the archive's own
     * positions, so two concurrent streams interleave exactly as recorded and neither consumes the other's records; a
     * `cancel` record means the recorder's consumer stopped, and the replay stops there too.
     */
    const streamItems = (operationId: string, call: string): Stream.Stream<Schema.Json, ReplayConnectionError> =>
      Stream.unwrap(
        Effect.gen(function* () {
          // The call record was claimed already: a stream reads the deliveries that follow it for its own call.
          const positions = options.records.flatMap((record, index) => (isStreamDelivery(record) && record.call === call ? [index] : []))
          const cursor = yield* Ref.make(0)

          return Stream.fromEffectRepeat(
            Effect.gen(function* () {
              const step = yield* Ref.getAndUpdate(cursor, current => current + 1)
              const index = positions[step]
              const at = index === undefined ? undefined : options.records[index]
              if (at === undefined)
                return yield* divergent({ kind: 'exhausted', operation: operationId, path: 'records', expected: call, actual: 'end of recording' })
              yield* Ref.update(delivered, records => [...records, at])
              if (at.kind === 'item') return { _tag: 'item' as const, item: at.item }
              if (at.kind === 'end' || at.kind === 'cancel') return { _tag: 'end' as const, record: at }
              return yield* divergent({
                kind: 'extra',
                seq: at.seq,
                operation: operationId,
                path: 'kind',
                expected: `item, end or cancel for ${call}`,
                actual: at.kind,
              })
            }),
          ).pipe(
            Stream.takeUntil(step => step._tag === 'end'),
            Stream.map(step => (step._tag === 'item' ? step.item : undefined)),
            Stream.filter(value => value !== undefined),
          )
        }),
      )

    const connection: ReplayConnectionInterface = {
      channel: 'remote',
      participant: Effect.succeed(options.participant),
      invoke: (operation, input) =>
        encodeInput(operation, input).pipe(
          Effect.flatMap(encoded => invokeEncoded(operation.id, encoded)),
          Effect.flatMap(output => decodeOutput(operation, output)),
        ),
      stream: (operation, input) =>
        Stream.unwrap(Effect.map(encodeInput(operation, input), encoded => streamEncoded(operation.id, encoded))).pipe(
          Stream.mapEffect(output => decodeOutput(operation, output)),
        ),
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
  Schema.is(OperationFailed)(recorded) ? recorded : Schema.is(InvalidInput)(recorded) ? recorded : new OperationFailed({ operationId, error: recorded })

const encodeInput = <I, O, E, K extends 'query' | 'mutation' | 'stream' | 'subscription'>(operation: OperationDef<I, O, E, K>, input: I) =>
  Schema.encodeEffect(Codecs.json(operation.input))(input).pipe(
    Effect.mapError(
      () =>
        new InvalidInput({
          operationId: operation.id,
          message: 'Input does not match the replay operation Schema.',
          by: 'replay',
          hint: 'Pass an input that matches the operation contract.',
        }),
    ),
  )

const decodeOutput = <I, O, E, K extends 'query' | 'mutation' | 'stream' | 'subscription'>(operation: OperationDef<I, O, E, K>, recorded: Schema.Json) =>
  Schema.decodeUnknownEffect(Codecs.json(operation.output))(recorded).pipe(
    Effect.mapError(() => new OperationFailed({ operationId: operation.id, error: 'Recorded output does not match the operation contract.' })),
  )

/** The comparison a divergence reports: a shape and the first field path two payloads differ at. */
export const Drift = { shapeOf, firstDifference: firstDifferenceOf }
