import { cliErrors } from './errors.ts'

/** One plugin this installation has off, the command it would have answered, and why it is off. */
export interface OffPlugin {
  readonly id: string
  /** The command a person typed, spelled as the tree spells it (`notre code run`), never an argument. */
  readonly command: string
  readonly state: 'disabled' | 'builtin-off'
  /** Found by the plugin's declaration of the typed line itself, not by its first word naming the plugin. */
  readonly declared?: boolean
}

/** The refusal for a command whose plugin is off: which plugin, that it is off, and the one command that turns it on. */
export const offPluginFailure = (off: OffPlugin) =>
  cliErrors.failure(
    off.state === 'builtin-off'
      ? `the ${off.id} plugin is built in and disabled, so ${off.command} is not a command`
      : `the ${off.id} plugin is disabled, so ${off.command} is not a command`,
    off.state === 'builtin-off'
      ? `Enable it: notre plugins enable ${off.id}. See what it does: notre plugins info ${off.id}.`
      : `Enable it: notre plugins enable ${off.id}. If it will not load, notre plugins history says what its file did, and notre plugins update ${off.id} reinstalls it.`,
    'unknown_command',
  )
