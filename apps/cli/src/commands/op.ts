import { Effect, Stream } from 'effect'
import { cliErrors } from '../errors.ts'
import { formats } from '../format.ts'
import { Output } from '../output.ts'
import { withCliRuntime } from '../runtime.ts'

export interface OpOptions {
  readonly operation: string
  /** The JSON argv argument; `{}` when omitted. */
  readonly input: string
}

/** The kernel decodes with the operation's input schema and encodes with its output schema; the CLI only parses argv JSON. */
const parseInput = (options: OpOptions) =>
  formats
    .parseJsonPayload(options.input)
    .pipe(
      Effect.mapError(error =>
        cliErrors.failure(`the input for ${options.operation} is not JSON: ${error.message}`, 'Pass one JSON argument, e.g. \'{"title":"hello"}\'.'),
      ),
    )

/** `mao op run`: one encoded call, printed as JSON. Streaming operations need `mao op watch`. */
export const runOp = (options: OpOptions) =>
  withCliRuntime(({ kernel }) =>
    Effect.gen(function* () {
      const out = yield* Output
      const input = yield* parseInput(options)
      const output = yield* kernel.invokeEncoded(options.operation, input).pipe(Effect.mapError(cliErrors.renderWireError))
      yield* out.line(yield* formats.prettyJson(output))
    }),
  )

/** `mao op watch`: every encoded element of a streaming operation, one compact JSON document per line. */
export const watchOp = (options: OpOptions) =>
  withCliRuntime(({ kernel }) =>
    Effect.gen(function* () {
      const out = yield* Output
      const input = yield* parseInput(options)
      yield* kernel.streamEncoded(options.operation, input).pipe(
        Stream.runForEach(element => Effect.flatMap(formats.compactJson(element), text => out.line(text))),
        Effect.mapError(cliErrors.renderWireError),
      )
    }),
  )
