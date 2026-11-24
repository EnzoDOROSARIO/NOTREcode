import { Effect, Stdio, Stream } from 'effect'
import { cliErrors } from './errors.ts'

/** `-` reads the text from stdin, so long JSON never fights shell quoting (BB's `--prompt-file -`); anything else is the text. */
export const readInput = (text: string) =>
  text === '-'
    ? Effect.gen(function* () {
        const stdio = yield* Stdio.Stdio
        return yield* Stream.mkString(Stream.decodeText(stdio.stdin)).pipe(
          Effect.mapError(error =>
            cliErrors.failure(`stdin could not be read: ${error.message}`, 'Pipe the input into the command, or pass it as an argument.'),
          ),
        )
      })
    : Effect.succeed(text)
