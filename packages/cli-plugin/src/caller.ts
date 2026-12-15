import type { OperationDef, StreamKind, UnaryKind } from '@notrecode/kernel/operation'
import { Context, type Effect, type Schema, type Stream } from 'effect'
import type { CliFailure } from './errors.ts'

/** One unary call, wherever it runs: this process's kernel, or the installation's running `notre serve`. */
export interface CallerShape {
  /** Where these calls run: `false` for this process's kernel, `true` for the installation's `notre serve`. A command that fills an input from this machine (a project path from the current directory) reads it before naming one the other side must resolve. */
  readonly remote: boolean
  readonly invoke: <I, O, E>(operation: OperationDef<I, O, E, UnaryKind>, input: I) => Effect.Effect<O, CliFailure>
  /**
   * The same call, keeping the operation's own typed error: a command that reacts to one failure (an install asking for
   * more permissions than it was granted) reads its fields. The wire carries them through the operation's error Schema.
   * Every other command uses `invoke`, which renders the failure the way the command prints it.
   */
  readonly invokeTyped: <I, O, E>(operation: OperationDef<I, O, E, UnaryKind>, input: I) => Effect.Effect<O, CliFailure | E>
  /**
   * One call by operation id with a JSON input, answering the encoded output: a command that names its operation at
   * runtime (`ops run`, `notre tool`, `plugins add`'s onboarding) does not know its Schema, and the side that runs it
   * decodes the input. A failure keeps the operation id the caller named, the way `ops run` prints it.
   */
  readonly invokeEncoded: (operationId: string, input: Schema.Json) => Effect.Effect<Schema.Json, CliFailure>
  /**
   * A stream or subscription. Remotely it rides the server's WebSocket transport, opened with the stream and closed when
   * it ends or the command is interrupted (Ctrl-C), which cancels it on the server.
   */
  readonly stream: <I, O, E>(operation: OperationDef<I, O, E, StreamKind>, input: I) => Stream.Stream<O, CliFailure>
  /** A stream by operation id with a JSON input, answering encoded elements (`ops watch`). */
  readonly streamEncoded: (operationId: string, input: Schema.Json) => Stream.Stream<unknown, CliFailure>
}

export class Caller extends Context.Service<Caller, CallerShape>()('notrecode/cli/Caller') {}
