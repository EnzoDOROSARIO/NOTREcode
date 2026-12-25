import { ParsedCommand } from '@notrecode/host'
import { Effect } from 'effect'
import { ChildProcessSpawner } from 'effect/process'
import { type Foreground, foregroundOf, readsKeys } from './foreground.ts'

const lineEditorShells: ReadonlySet<string> = new Set('sh bash ash rbash zsh fish ksh mksh tcsh csh yash pwsh'.split(' '))

/** Whether the command at the shell's pid is a shell with a command-line editor; `dash` has none, `tmux` is not a shell, and `nu` and `elvish` do not know `&&` so a reused script cannot be typed there. */
export const isLineEditorShell = (command: string): boolean => lineEditorShells.has(command)

/** Shells whose prompt can be read, but which are never reused: only a terminal opened for the code may take it there. */
const freshOnlyShells: ReadonlySet<string> = new Set(['nu', 'elvish'])

/** Whether a terminal just opened for the code may take it once this shell reads keys. */
export const isFreshPromptShell = (command: string): boolean => isLineEditorShell(command) || freshOnlyShells.has(command)

/** Reads what a terminal's shell does now, from the process table and its terminal's modes. */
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
  const foreground: ShellReader['foreground'] = shell =>
    shell === null
      ? Effect.succeed(undefined)
      : spawner.string(ParsedCommand.make('ps', ['-A', '-o', 'pid=,pgid=,tpgid=,tty=,comm='])).pipe(
          Effect.map(table => foregroundOf({ table, shell })),
          Effect.orElseSucceed(() => undefined),
        )
  const atPrompt: ShellReader['atPrompt'] = (shell, options) =>
    Effect.gen(function* () {
      const now = yield* foreground(shell)
      const known = options?.fresh === true ? isFreshPromptShell : isLineEditorShell
      if (now === undefined || now.commands.length > 0 || !known(now.shell)) return false
      const modes = spawner.string(ParsedCommand.make('sh', ['-c', 'stty -a < "$1"', 'sh', `/dev/${now.tty}`]))

      return yield* modes.pipe(
        Effect.map(readsKeys),
        Effect.orElseSucceed(() => false),
      )
    })
  return { foreground, atPrompt }
})
