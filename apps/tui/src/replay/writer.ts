import type { Capture, ReplayRecord } from '@notrecode/replay'
import { Effect, Option, Ref, Schema } from 'effect'
import type { InjectedMessage } from './messages.ts'

/**
 * Writes the TUI's records into a capture: one counter numbers them (a v1 archive's sequences are contiguous) and one
 * virtual offset orders them, so two replays read the same boundary positions. The offsets here are the recording's
 * order, not a wall-clock measurement — the virtual clock a replay runs on only needs them to move forward
 * (plan 3.1.3) — which is why a recording made on a loaded machine replays byte-identically.
 *
 * A write that would cross a capture ceiling stops the recording instead of failing the session: a truncated archive
 * says so in its footer, and every later message is dropped, never silently written out of order.
 */
export interface TuiRecordWriter {
  /** What the user did, written before the effects it triggers so a replay reaches the same positions in order. */
  readonly input: (message: InjectedMessage) => Effect.Effect<void>
  /** The tag of a message an operation or subscription produced: checked once on replay, never injected. */
  readonly witness: (tag: string) => Effect.Effect<void>
  /** An operation call, its projected input and its recorded answer. */
  readonly call: (call: string, operation: string, input: Schema.Json) => Effect.Effect<void>
  readonly result: (call: string, output: Schema.Json) => Effect.Effect<void>
  /** A recorded failure: the operation's own encoded error, or a kernel error the UI reads the same way it does live. */
  readonly fail: (call: string, error: Schema.Json) => Effect.Effect<void>
  readonly item: (call: string, item: Schema.Json) => Effect.Effect<void>
  readonly end: (call: string, reason: 'completed' | 'interrupted' | 'lagged') => Effect.Effect<void>
  /** The consumer stopped the stream (a view closed): the replay stops reading it there too. */
  readonly cancel: (call: string) => Effect.Effect<void>
  /** A frame boundary: the frame index the loop drew, without its cells (those live in a fixture, never in a payload). */
  readonly render: (frame: number) => Effect.Effect<void>
}

export interface TuiRecordSink {
  readonly writer: TuiRecordWriter
  /** Ids for the streams and calls, minted by the recorder so two recordings number them the same way. */
  readonly nextCall: Effect.Effect<string>
  /** The ceiling the capture stopped at, or none. A stopped capture's footer says `truncated`. */
  readonly stopped: Effect.Effect<Option.Option<string>>
  /** How many records were written: the archive the recorder finished holds exactly these. */
  readonly written: Effect.Effect<number>
}

/** One record per write, or none once the capture stopped at a ceiling. */
export const makeRecordWriter = (options: { readonly capture: Capture; readonly stepNanos?: number }): Effect.Effect<TuiRecordSink> =>
  Effect.gen(function* () {
    const written = yield* Ref.make(0)
    const calls = yield* Ref.make(0)
    const stopped = yield* Ref.make<Option.Option<string>>(Option.none())

    const stepNanos = options.stepNanos ?? 1_000_000
    const write = (build: (position: { readonly seq: number; readonly offsetNanos: number }) => ReplayRecord): Effect.Effect<void> =>
      Effect.gen(function* () {
        if (Option.isSome(yield* Ref.get(stopped))) return
        const seq = yield* Ref.get(written)
        yield* Ref.set(written, seq + 1)
        const outcome = yield* Effect.result(options.capture.write(build({ seq, offsetNanos: seq * stepNanos })))
        if (outcome._tag === 'Failure') yield* Ref.set(stopped, Option.some(`${outcome.failure.limit}: ${outcome.failure.detail}`))
      })
    return {
      writer: {
        input: message => write(({ seq, offsetNanos }) => ({ kind: 'ui-input', seq, offsetNanos, source: 'ui', input: message })),
        witness: tag => write(({ seq, offsetNanos }) => ({ kind: 'witness', seq, offsetNanos, source: 'ui', message: tag })),
        call: (call, operation, input) => write(({ seq, offsetNanos }) => ({ kind: 'call', seq, offsetNanos, source: 'operation', call, operation, input })),
        result: (call, output) => write(({ seq, offsetNanos }) => ({ kind: 'result', seq, offsetNanos, source: 'operation', call, output })),
        fail: (call, error) => write(({ seq, offsetNanos }) => ({ kind: 'fail', seq, offsetNanos, source: 'operation', call, error })),
        item: (call, item) => write(({ seq, offsetNanos }) => ({ kind: 'item', seq, offsetNanos, source: 'operation', call, item })),
        end: (call, reason) => write(({ seq, offsetNanos }) => ({ kind: 'end', seq, offsetNanos, source: 'operation', call, reason })),
        cancel: call => write(({ seq, offsetNanos }) => ({ kind: 'cancel', seq, offsetNanos, source: 'operation', call })),
        render: frame => write(({ seq, offsetNanos }) => ({ kind: 'render', seq, offsetNanos, source: 'scheduler', frame })),
      },
      nextCall: Effect.map(
        Ref.getAndUpdate(calls, current => current + 1),
        index => `call:${index}`,
      ),
      stopped: Ref.get(stopped),
      written: Ref.get(written),
    }
  })
