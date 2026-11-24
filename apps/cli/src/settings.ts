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
