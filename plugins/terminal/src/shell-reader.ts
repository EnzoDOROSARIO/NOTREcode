import { ParsedCommand } from '@notrecode/host'
import { Effect } from 'effect'
import { ChildProcessSpawner } from 'effect/process'
import { type Foreground, foregroundOf, promptProbeOf, readsKeys, shellForegroundOf } from './foreground.ts'

const lineEditorShells: ReadonlySet<string> = new Set('sh bash ash rbash zsh fish ksh mksh tcsh csh yash pwsh'.split(' '))

/** Whether the command at the shell's pid is a shell with a command-line editor; `dash` has none, `tmux` is not a shell, and `nu` and `elvish` do not know `&&` so a reused script cannot be typed there. */
export const isLineEditorShell = (command: string): boolean => lineEditorShells.has(command)

/** Shells whose prompt can be read, but which are never reused: only a terminal opened for the code may take it there. */
const freshOnlyShells: ReadonlySet<string> = new Set(['nu', 'elvish'])

/** Whether a terminal just opened for the code may take it once this shell reads keys. */
export const isFreshPromptShell = (command: string): boolean => isLineEditorShell(command) || freshOnlyShells.has(command)

/**
 * One POSIX `sh` program that reads the shell's `ps` row and then the `stty -a` modes of that terminal, so checking for
 * a prompt starts one program instead of `ps` and then `sh`. Row first, then the modes; a missing row or terminal exits
 * before the modes print.
 */
const promptProbeScript = `row=$(ps -o pid=,pgid=,tpgid=,tty=,comm= -p "$1") || exit 1
[ -n "$row" ] || exit 1
printf '%s\\n' "$row"
set -f
set -- $row
[ $# -ge 4 ] || exit 1
tty=$4
case "$tty" in '?'|'??'|'') exit 1 ;; esac
stty -a < "/dev/$tty"`

/** Reads what a terminal's shell does now, from its own `ps` row and its terminal's modes. */
export interface ShellReader {
  /** What `shell` runs in the foreground; `undefined` when the process table does not say. */
  readonly foreground: (shell: number | null) => Effect.Effect<Foreground | undefined>
  /**
   * Whether `shell` reads a command line now. One that cannot be read is not at its prompt: nothing is typed on a guess.
   * `fresh`: the terminal was just opened for this code, so a shell that is never reused counts too.
   */
  readonly atPrompt: (shell: number | null, options?: { readonly fresh: boolean }) => Effect.Effect<boolean>
}

export const makeShellReader: Effect.Effect<ShellReader, never, ChildProcessSpawner.ChildProcessSpawner> = Effect.gen(function* () {
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
  const wholeTable = () => spawner.string(ParsedCommand.make('ps', ['-A', '-o', 'pid=,pgid=,tpgid=,tty=,comm=']))
  const foreground: ShellReader['foreground'] = shell => {
    if (shell === null) return Effect.succeed(undefined)
    return Effect.gen(function* () {
      const row = yield* spawner.string(ParsedCommand.make('ps', ['-o', 'pid=,pgid=,tpgid=,tty=,comm=', '-p', String(shell)]))
      const verdict = shellForegroundOf({ row, shell })
      if (verdict.kind === 'own') return verdict.foreground
      if (verdict.kind === 'unknown') return undefined
      return yield* wholeTable().pipe(Effect.map(table => foregroundOf({ table, shell })))
    }).pipe(Effect.orElseSucceed(() => undefined))
  }
  const atPrompt: ShellReader['atPrompt'] = (shell, options) => {
    if (shell === null) return Effect.succeed(false)
    const known = options?.fresh === true ? isFreshPromptShell : isLineEditorShell

    return spawner.string(ParsedCommand.make('sh', ['-c', promptProbeScript, 'sh', String(shell)])).pipe(
      Effect.map(output => {
        const probe = promptProbeOf(output)
        if (probe === undefined) return false
        const verdict = shellForegroundOf({ row: probe.row, shell })

        return verdict.kind === 'own' && known(verdict.foreground.shell) && readsKeys(probe.modes, verdict.foreground.shell)
      }),
      Effect.orElseSucceed(() => false),
    )
  }

  return { foreground, atPrompt }
})
