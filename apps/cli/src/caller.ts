import type { OperationDef, UnaryKind } from '@maocode/kernel'
import { Effect, Schema } from 'effect'
import { cliErrors, type CliFailure } from './errors.ts'
import { invokeServer, serverTarget } from './remote.ts'
import type { RemoteTarget } from './remote-flags.ts'
import { type CliEnvironment, type CliRequirements, type CliRuntimeOptions, withCliRuntime, withCoreRuntime } from './runtime.ts'

/** One unary call, wherever it runs: this process's kernel, or the installation's running `mao serve`. */
export interface Caller {
  readonly invoke: <I, O, E>(operation: OperationDef<I, O, E, UnaryKind>, input: I) => Effect.Effect<O, CliFailure>
}

/** The wire's input codec: `--input`, flags and positionals build a value, and the server decodes its own schema. */
const encodedInput = <I, O, E>(operation: OperationDef<I, O, E, UnaryKind>, input: I): Effect.Effect<unknown, CliFailure> =>
  Schema.encodeUnknownEffect(Schema.toCodecJson(operation.input))(input).pipe(
    Effect.mapError(error =>
      cliErrors.failure(
        `${operation.id} input is not valid: ${error.message}`,
        `Check the value against \`mao ops describe ${operation.id}\`.`,
        'invalid_value',
      ),
    ),
  )

/**
 * Runs `use` with a caller for `target`, so a hand-written command makes one code path work in both places. Local
 * boots the profile the command asks for (its capabilities included). Remote boots only the core profile, because all it
 * needs is `server.host:server.port` and the token, then sends one `POST /invoke/<id>` per call: the work runs there.
 */
export const withCaller = <A>(
  target: RemoteTarget,
  profile: CliRuntimeOptions,
  use: (caller: Caller) => Effect.Effect<A, CliFailure, CliEnvironment>,
): Effect.Effect<A, CliFailure, CliRequirements> =>
  target._tag === 'Remote'
    ? withCoreRuntime(
        () =>
          Effect.flatMap(serverTarget({ url: target.url }), server =>
            use({
              invoke: (operation, input) => Effect.flatMap(encodedInput(operation, input), body => invokeServer(server, operation, body)),
            }),
          ),
        { pluginLoad: 'off' },
      )
    : withCliRuntime(
        ({ kernel }) => use({ invoke: (operation, input) => kernel.invoke(operation, input).pipe(Effect.mapError(cliErrors.renderError)) }),
        profile,
      )
