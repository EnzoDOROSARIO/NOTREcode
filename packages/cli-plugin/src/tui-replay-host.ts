import type { AnyOperation } from '@notrecode/kernel/operation'
import { Context, Effect } from 'effect'
import { type CliFailure, failure } from './errors.ts'
import type { CliKernelShape } from './kernel.ts'

/**
 * What a plugin's `replay` command asks of the full-screen terminal UI it does not own: run it recorded, or play a recording
 * in it. The TUI loop, its frames and its raw terminal belong to the shell, so the CLI provides this host and a plugin
 * never imports the TUI. The plugin keeps what a recording is: the operations a session is decoded through and the
 * projectors a capture writes through.
 */

/** The fields of one operation family a capture may write verbatim; the `@notrecode/replay` projector shape. */
interface TuiReplayProjector {
  readonly operations: ReadonlyArray<string>
  readonly fields: ReadonlyArray<string>
}

/** One field a capture could not write, named by operation and path, never by value. */
interface TuiReplayGap {
  readonly operation: string
  readonly field: string
  readonly reason: string
}

interface TuiRecorded {
  /** The `.notrereplay` text. */
  readonly archive: string
  readonly gaps: ReadonlyArray<TuiReplayGap>
  /** `false` when the session stopped with a call in flight: the archive ends between a message and its answer. */
  readonly settled: boolean
}

export interface TuiReplayHostShape {
  /** Runs the TUI on this kernel with every call, answer, input and frame captured, and returns once the person quits it. */
  readonly record: (options: {
    readonly kernel: CliKernelShape
    readonly color: string | undefined
    readonly mouse: boolean
    readonly projectors: ReadonlyArray<TuiReplayProjector>
    readonly producer: { readonly name: string; readonly revision: string }
  }) => Effect.Effect<TuiRecorded, CliFailure>
  /** Draws a recording's frames full screen with play/pause, step and jump, answering every call from the archive. */
  readonly play: (options: {
    readonly archive: string
    readonly name: string
    readonly color: string | undefined
    readonly frameMillis: number | undefined
    readonly operations: ReadonlyArray<AnyOperation>
  }) => Effect.Effect<{ readonly frames: number }, CliFailure>
}

export const TuiReplayHost = Context.Reference<TuiReplayHostShape | undefined>('notrecode/cli/TuiReplayHost', { defaultValue: () => undefined })

/** The host the CLI provides, or the refusal a process without a terminal UI gives. */
export const tuiReplayHost: Effect.Effect<TuiReplayHostShape, CliFailure> = Effect.flatMap(TuiReplayHost, found =>
  found === undefined
    ? Effect.fail(failure('this process has no terminal UI to record or play in', 'Run it from the `notre` CLI in a terminal: `notre replay record`.'))
    : Effect.succeed(found),
)
