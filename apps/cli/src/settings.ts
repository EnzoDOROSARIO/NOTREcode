import { Context } from 'effect'

/** How this invocation renders: decided once from argv and the environment, read by every command and the error path. */
export interface CliSettingsShape {
  /** `--json`: results are the bare operation output (JSONL for streams); failures are the JSON envelope on stderr. */
  readonly json: boolean
  /** `-q/--quiet`: no human success output. JSON and errors are unchanged. */
  readonly quiet: boolean
  /** ANSI styling; off for `--no-color`, `NO_COLOR`, `TERM=dumb`, `--json` and anything that is not a terminal. */
  readonly color: boolean
}

export const CliSettings = Context.Reference<CliSettingsShape>('maocode/cli/CliSettings', {
  defaultValue: () => ({ json: false, quiet: false, color: false }),
})

/** Flags after `--` are prompt text or operation input, never settings. */
const beforeOperands = (args: ReadonlyArray<string>) => {
  const end = args.indexOf('--')
  return end === -1 ? args : args.slice(0, end)
}

const valueOf = (args: ReadonlyArray<string>, name: string): string | undefined => {
  const index = args.indexOf(name)
  if (index !== -1) return args[index + 1]
  const inline = args.find(arg => arg.startsWith(`${name}=`))
  return inline?.slice(name.length + 1)
}

/**
 * `mao --profile <name> <command>`: the user profile for this invocation (the same as `MAOCODE_PROFILE=<name>`). Only
 * before the command, so a command's own `--profile` (`mao dsh import --profile`, a DSH profile) keeps its meaning.
 */
export const leadingProfile = (args: ReadonlyArray<string>): { readonly profile: string | undefined; readonly args: ReadonlyArray<string> } => {
  const [first, second, ...rest] = args
  if (first === '--profile') return { profile: second ?? '', args: rest }
  if (first?.startsWith('--profile=') === true) return { profile: first.slice('--profile='.length), args: args.slice(1) }
  return { profile: undefined, args }
}

export interface SettingsEnvironment {
  readonly stdoutIsTerminal: boolean
  readonly noColor: boolean
  readonly dumbTerminal: boolean
}

/**
 * Read before parsing, because a parse failure must already know whether to print the JSON envelope. The same names are
 * declared as global flags on the command, so they are accepted anywhere and listed in `--help`.
 * `--output-format json|stream-json` (headless mode) also selects JSON failures.
 */
export const settingsFromArgs = (args: ReadonlyArray<string>, environment: SettingsEnvironment): CliSettingsShape => {
  const flags = beforeOperands(args)
  const outputFormat = valueOf(flags, '--output-format')
  const json = flags.includes('--json') || outputFormat === 'json' || outputFormat === 'stream-json'
  return {
    json,
    quiet: flags.includes('--quiet') || flags.includes('-q'),
    color: !json && environment.stdoutIsTerminal && !environment.noColor && !environment.dumbTerminal && !flags.includes('--no-color'),
  }
}
