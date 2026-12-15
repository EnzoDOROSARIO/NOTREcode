import { cliErrors } from './errors.ts'

/** One plugin this installation has off, the command it would have answered, and why it is off. */
export interface OffPlugin {
  readonly id: string
  /** The command a person typed, spelled as the tree spells it (`notre code run`), never an argument. */
  readonly command: string
  readonly state: 'disabled' | 'builtin-off'
  /** Found by the plugin's declaration of the typed line itself, not by its first word naming the plugin. */
  readonly declared?: boolean
  /** The declaration's own refusal for this command, its `{home}` already filled in. */
  readonly whenOff?: { readonly message: string; readonly hint: string }
}

/** The refusal for a command whose plugin is off: which plugin, that it is off, and the one command that turns it on. */
export const offPluginFailure = (off: OffPlugin) =>
  off.whenOff === undefined
    ? cliErrors.failure(
        off.state === 'builtin-off'
          ? `the ${off.id} plugin is built in and disabled, so ${off.command} is not a command`
          : `the ${off.id} plugin is disabled, so ${off.command} is not a command`,
        off.state === 'builtin-off'
          ? `Enable it: notre plugins enable ${off.id}. See what it does: notre plugins info ${off.id}.`
          : `Enable it: notre plugins enable ${off.id}. If it will not load, notre plugins history says what its file did, and notre plugins update ${off.id} reinstalls it.`,
        'unknown_command',
      )
    : // A command that declared its own refusal while off answers like it is off in a kernel: its message, its hint, and
      // the code a person gets from the command once its plugin is loaded but off.
      cliErrors.failure(off.whenOff.message, off.whenOff.hint, 'operation_failed')
