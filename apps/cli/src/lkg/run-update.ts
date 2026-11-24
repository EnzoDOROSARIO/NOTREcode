import { Effect } from 'effect'
import type { Installation } from './install-kind.ts'
import { capture, shellQuote } from './process.ts'

export interface UpdateRun {
  /** The command as a person would retype it; `null` when the install kind has none to run. */
  readonly command: string | null
  /** Whether it was executed (`--yes`), rather than only printed. */
  readonly ran: boolean
  readonly exitCode: number | null
  /** The end of its output (at most 4000 characters). */
  readonly output: string
}

/**
 * `mao upgrade --run`: the install kind's own update command (npm, pnpm, nix profile, a binary rebuilt from a checkout).
 * Without `yes` it is only printed, so nothing changes until the user confirms.
 */
export const runUpdate = (options: { readonly installation: Installation; readonly yes: boolean; readonly cwd: string }) =>
  Effect.gen(function* () {
    const argv = options.installation.run
    if (argv === null) return { command: null, ran: false, exitCode: null, output: '' } satisfies UpdateRun
    const command = shellQuote(argv)
    const [program, ...args] = argv
    if (!options.yes || program === undefined) return { command, ran: false, exitCode: null, output: '' } satisfies UpdateRun
    const result = yield* capture({ command: program, args, cwd: options.cwd, timeout: '15 minutes' }).pipe(
      Effect.withSpan('installation update', { attributes: { kind: options.installation.kind } }),
    )
    return { command, ran: true, exitCode: result.exitCode, output: `${result.stdout}${result.stderr}`.slice(-4000) } satisfies UpdateRun
  })
