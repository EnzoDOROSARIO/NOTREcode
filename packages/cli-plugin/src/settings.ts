import { Context } from 'effect'

/**
 * How this invocation renders: decided once from argv and the environment, read by every command and the error path.
 *
 * The render context — the width a human layout may use, the two terminal answers and the effective colour — is decided
 * here too, from the same place, so a renderer never asks the process a second time and a test can pin a piped stdout
 * beside a terminal stderr. `undefined` means the caller did not say: the CLI's sink answers it where one exists, and a
 * renderer that gets no answer keeps its own default rather than a made-up one.
 */
export interface CliSettingsShape {
  /** `--json`: results are the bare operation output (JSONL for streams); failures are the JSON envelope on stderr. */
  readonly json: boolean
  /** `-q/--quiet`: no human success output. JSON and errors are unchanged. */
  readonly quiet: boolean
  /** `--verbose`: the run's own trace (`[run activity …]`, queued/running) on stderr; a quiet turn hides it. */
  readonly verbose: boolean
  /** ANSI styling; off for `--no-color`, `NO_COLOR`, `TERM=dumb`, `--json` and anything that is not a terminal. */
  readonly color: boolean
  /** Columns a human layout may use; 0 when nothing measured one (a pipe), so a renderer keeps its own default. */
  readonly width?: number
  /** stdout is a terminal: the result stream may be laid out for a person. */
  readonly stdoutIsTerminal?: boolean
  /** stderr is a terminal on its own: progress and diagnostics may redraw there even when stdout is redirected. */
  readonly stderrIsTerminal?: boolean
}

export const CliSettings = Context.Reference<CliSettingsShape>('notrecode/cli/CliSettings', {
  defaultValue: () => ({ json: false, quiet: false, verbose: false, color: false }),
})
