import { type KernelShape, type OperationDef, type StreamKind, type UnaryKind, WireError } from '@maocode/kernel'
import { Effect, Option, Schema, Stream } from 'effect'
import { cliErrors, type CliFailure } from './errors.ts'
import { ServerCalls, invokeServer, serverTarget } from './remote.ts'
import type { RemoteTarget } from './remote-flags.ts'
import { type CliEnvironment, type CliRequirements, type CliRuntimeOptions, withCliRuntime, withCoreRuntime } from './runtime.ts'

/** One unary call, wherever it runs: this process's kernel, or the installation's running `mao serve`. */
export interface Caller {
  readonly invoke: <I, O, E>(operation: OperationDef<I, O, E, UnaryKind>, input: I) => Effect.Effect<O, CliFailure>
  /**
   * The same call, keeping the operation's own typed error: a command that reacts to one failure (an install asking for
   * more permissions than it was granted) reads its fields. The wire carries them through the operation's error Schema.
   * Every other command uses `invoke`, which renders the failure the way the command prints it.
   */
  readonly invokeTyped: <I, O, E>(operation: OperationDef<I, O, E, UnaryKind>, input: I) => Effect.Effect<O, CliFailure | E>
  /**
   * One call by operation id with a JSON input, answering the encoded output: a command that names its operation at
   * runtime (`ops run`, `mao tool`, `plugins add`'s onboarding) does not know its Schema, and the side that runs it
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

const isWireError = Schema.is(WireError)

/** The operation's own error when the wire carries it (`OperationFailed`), else the failure a command prints. */
const typedFailure = <E>(operation: { readonly error?: Schema.Codec<E, unknown> }, error: WireError | CliFailure): CliFailure | E => {
  if (!isWireError(error)) return error
  if (error._tag !== 'OperationFailed' || operation.error === undefined) return cliErrors.renderCommandError(error)
  return Option.getOrElse(Schema.decodeUnknownOption(Schema.toCodecJson(operation.error))(error.error), () => cliErrors.renderCommandError(error))
}

/** This process's kernel behind a `Caller`, for a command that can also run the same calls on a server. */
export const callerOf = (kernel: KernelShape): Caller => ({
  invoke: (operation, input) => kernel.invoke(operation, input).pipe(Effect.mapError(cliErrors.renderError)),
  invokeTyped: (operation, input) =>
    kernel.invoke(operation, input).pipe(Effect.mapError(error => (isWireError(error) ? cliErrors.renderError(error) : error))),
  invokeEncoded: (operationId, input) =>
    kernel.invokeEncoded(operationId, input).pipe(
      Effect.flatMap(output => Schema.decodeUnknownEffect(Schema.Json)(output)),
      Effect.mapError(cliErrors.renderError),
    ),
  stream: (operation, input) => kernel.stream(operation, input).pipe(Stream.mapError(cliErrors.renderError)),
  streamEncoded: (operationId, input) => kernel.streamEncoded(operationId, input).pipe(Stream.mapError(cliErrors.renderError)),
})

/**
 * Runs `use` with a caller for `target`, so a hand-written command makes one code path work in both places. Local
 * boots the profile the command asks for (its capabilities included). Remote boots only the core profile, because all it
 * needs is `server.host:server.port` and the token, then sends one `POST /invoke/<id>` per call (and opens the WebSocket
 * transport per stream): the work runs there.
 * `E` is an operation's own error a command reacts to (`invokeTyped`); the runtime renders it either way.
 */
export const withCaller = <A, E = never>(
  target: RemoteTarget,
  profile: CliRuntimeOptions,
  use: (caller: Caller) => Effect.Effect<A, CliFailure | E, CliEnvironment>,
): Effect.Effect<A, CliFailure | E, CliRequirements> =>
  target._tag === 'Remote'
    ? withCoreRuntime(
        () =>
          Effect.flatMap(serverTarget({ url: target.url, server: target.server }), server =>
            use({
              invoke: (operation, input) => ServerCalls.rendered(server, operation, input),
              invokeTyped: (operation, input) => ServerCalls.wire(server, operation, input).pipe(Effect.mapError(error => typedFailure(operation, error))),
              invokeEncoded: (operationId, input) =>
                invokeServer(server, { id: operationId, output: Schema.Unknown }, input, { renderError: cliErrors.renderWireError }).pipe(
                  Effect.flatMap(output => Schema.decodeUnknownEffect(Schema.Json)(output)),
                  Effect.mapError(cliErrors.renderError),
                ),
              stream: (operation, input) => ServerCalls.stream(server, operation, input),
              streamEncoded: (operationId, input) => ServerCalls.streamEncoded(server, operationId, input),
            }),
          ),
        { pluginLoad: 'off' },
      )
    : withCliRuntime(({ kernel }) => use(callerOf(kernel)), profile)
