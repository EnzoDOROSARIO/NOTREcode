import { Effect, Stdio } from 'effect'
import { Prompt } from 'effect/cli'
import { cliErrors } from './errors.ts'
import { Output } from './output.ts'
import { CliSettings } from './settings.ts'

export interface ConfirmOptions {
  /** `--yes`: the person already said yes on the command line. */
  readonly yes: boolean
  /** The y/n question a terminal shows. */
  readonly question: string
  /** What fails when nobody can be asked (a pipe, `--json`): the message, and the hint that names `--yes`. */
  readonly unattended: { readonly message: string; readonly hint: string }
}

/**
 * Asks once before a state change the user must agree to: `--yes` answers it, a terminal shows `y/n`, anything else
 * (a pipe, `--json`) fails with the way out instead of hanging. `false` means the person said no.
 */
export const confirm = (options: ConfirmOptions) =>
  Effect.gen(function* () {
    if (options.yes) return true
    const settings = yield* CliSettings
    const stdio = yield* Stdio.Stdio
    const terminal = !settings.json && (yield* stdio.stdinIsTerminal)
    if (!terminal) return yield* cliErrors.failure(options.unattended.message, options.unattended.hint)
    const out = yield* Output
    yield* out.status(options.question)
    return yield* Prompt.run(Prompt.Confirm({ message: 'Continue?', initial: false })).pipe(Effect.catchTag('QuitError', () => Effect.succeed(false)))
  })
