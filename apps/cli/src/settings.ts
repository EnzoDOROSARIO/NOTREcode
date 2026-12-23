import type { CliSettingsShape } from '@notrecode/cli-plugin'
export { CliSettings } from '@notrecode/cli-plugin'
export type { CliSettingsShape } from '@notrecode/cli-plugin'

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
 * The options a user may put before a command: `notre --profile <name> <command>`, `notre --secrets-stdin <command>`, and
 * `--safe` anywhere before `--`. `--profile` is read only before the command, so a command's own `--profile` (`notre dsh
 * import --profile`, a DSH profile) keeps its meaning; `--safe` is also declared as a global flag, so `notre serve --safe`
 * parses.
 */
export interface LeadingOptions {
  readonly profile: string | undefined
  readonly safe: boolean
  /** Stdin holds secrets for this one command (`secrets-stdin.ts`). */
  readonly secretsStdin: boolean
  readonly args: ReadonlyArray<string>
}

export const leadingOptions = (args: ReadonlyArray<string>): LeadingOptions => {
  const safe = beforeOperands(args).includes('--safe')
  let rest = args
  let secretsStdin = false
  let profile: string | undefined
  for (;;) {
    const [first] = rest
    if (first === '--safe') rest = rest.slice(1)
    else if (first === '--secrets-stdin') {
      secretsStdin = true
      rest = rest.slice(1)
    } else if (first === '--profile' && profile === undefined) {
      profile = rest[1] ?? ''
      rest = rest.slice(2)
    } else if (first?.startsWith('--profile=') === true && profile === undefined) {
      profile = first.slice('--profile='.length)
      rest = rest.slice(1)
    } else return { profile, safe, secretsStdin, args: rest }
  }
}

export interface SettingsEnvironment {
  readonly stdoutIsTerminal: boolean
  readonly noColor: boolean
  readonly dumbTerminal: boolean
  /** stderr's own answer: `notre threads list | head` still draws progress on a terminal stderr. Defaults to stdout's. */
  readonly stderrIsTerminal?: boolean
  /** Columns the terminal reported; omitted means nothing measured one, which a renderer reads as "use your own". */
  readonly columns?: number
}

/**
 * Read before parsing, because a parse failure must already know whether to print the JSON envelope. The same names are
 * declared as global flags on the command, so they are accepted anywhere and listed in `--help`.
 * `--output-format json|stream-json` (headless mode) also selects JSON failures.
 *
 * The render context is decided with the modes: colour follows **stdout** alone (a redirected result is a file or a pipe,
 * and no ANSI may land in it, even beside a real terminal stderr), while the two terminal answers stay independent so a
 * command piped into `head` still draws progress and hints on its terminal stderr. `width` is 0 unless a terminal reported
 * its columns: a renderer that gets 0 keeps its own default instead of pretending to an 80-column terminal.
 */
export const settingsFromArgs = (args: ReadonlyArray<string>, environment: SettingsEnvironment): CliSettingsShape => {
  const flags = beforeOperands(args)
  const outputFormat = valueOf(flags, '--output-format')
  const json = flags.includes('--json') || outputFormat === 'json' || outputFormat === 'stream-json'
  return {
    json,
    quiet: flags.includes('--quiet') || flags.includes('-q'),
    verbose: flags.includes('--verbose'),
    color: !json && environment.stdoutIsTerminal && !environment.noColor && !environment.dumbTerminal && !flags.includes('--no-color'),
    width: environment.columns ?? 0,
    stdoutIsTerminal: environment.stdoutIsTerminal,
    stderrIsTerminal: environment.stderrIsTerminal ?? environment.stdoutIsTerminal,
  }
}
