import { Context, type Effect } from 'effect'
import type { CliFailure } from './errors.ts'

export interface ConfirmOptions {
  /** `--yes`: the person already said yes on the command line. */
  readonly yes: boolean
  /** The y/n question a terminal shows. */
  readonly question: string
  /** What fails when nobody can be asked (a pipe, `--json`): the message, and the hint that names `--yes`. */
  readonly unattended: { readonly message: string; readonly hint: string }
}

export class Confirm extends Context.Service<Confirm, (options: ConfirmOptions) => Effect.Effect<boolean, CliFailure>>()('notrecode/cli/Confirm') {}
