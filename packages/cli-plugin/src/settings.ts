import { Context } from 'effect'

/** How this invocation renders: decided once from argv and the environment, read by every command and the error path. */
export interface CliSettingsShape {
  /** `--json`: results are the bare operation output (JSONL for streams); failures are the JSON envelope on stderr. */
  readonly json: boolean
  /** `-q/--quiet`: no human success output. JSON and errors are unchanged. */
  readonly quiet: boolean
  /** `--verbose`: the run's own trace (`[run activity …]`, queued/running) on stderr; a quiet turn hides it. */
  readonly verbose: boolean
  /** ANSI styling; off for `--no-color`, `NO_COLOR`, `TERM=dumb`, `--json` and anything that is not a terminal. */
  readonly color: boolean
}

export const CliSettings = Context.Reference<CliSettingsShape>('maocode/cli/CliSettings', {
  defaultValue: () => ({ json: false, quiet: false, verbose: false, color: false }),
})
