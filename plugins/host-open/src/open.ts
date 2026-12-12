import { ChildProcess, type ChildProcessSpawner } from 'effect/process'
import { Duration, Effect, Option } from 'effect'
import type { EditorDefinition } from './editors.ts'
import type { FoundEditor } from './detect.ts'
import { OpenRefused } from './contracts.ts'

/**
 * Starting one editor: the argument shapes of the three launch styles (t3code's `resolveEditorCommand`, ported) and a
 * detached spawn. A GUI editor's command either exits quickly (VS Code's `code -g`) or holds the terminal until its window
 * closes (JetBrains' launchers), so a command still running after `launchTimeoutMillis` is a success, and only a non-zero
 * exit is a failure.
 */

/** How one editor is told which file to open, and where. A folder target carries no position. */
const launchArgs = (options: { readonly editor: EditorDefinition; readonly target: string; readonly line?: number | undefined }): ReadonlyArray<string> => {
  const { editor, target, line } = options
  if (editor.kind === 'file-manager') return [target]
  const base = editor.baseArgs ?? []
  if (line === undefined) return [...base, target]
  switch (editor.launchStyle) {
    case 'goto':
      return [...base, '-g', `${target}:${line}`]
    case 'direct-path':
      return [...base, `${target}:${line}`]
    case 'line-column':
      return [...base, '--line', String(line), target]
  }
}

const refused = (message: string, hint: string) => new OpenRefused({ reason: 'launch-failed', message, hint })

/**
 * Spawns the editor detached with its output ignored, then waits at most `timeoutMillis` for it to exit: a zero exit is
 * done, a non-zero one is a refusal naming the program, and a command still running (a JetBrains launcher holding the
 * window) is a success. The child is unrefed so it outlives this scope and the server that started it.
 */
export const launchEditor = (options: {
  readonly spawner: ChildProcessSpawner.ChildProcessSpawner['Service']
  readonly editor: EditorDefinition
  readonly found: FoundEditor
  readonly target: string
  readonly line?: number | undefined
  readonly timeoutMillis: number
}): Effect.Effect<void, OpenRefused> => {
  const program = options.found.command
  const failed = (detail: string) =>
    refused(
      `${program} could not start: ${detail}`,
      'Check that the editor still starts from a terminal on this machine (`notre host editors` lists what was found), then try again.',
    )
  return Effect.scoped(
    Effect.gen(function* () {
      const command = ChildProcess.make(program, launchArgs(options), {
        detached: true,
        stdin: 'ignore',
        stdout: 'ignore',
        stderr: 'ignore',
      })
      const handle = yield* options.spawner.spawn(command).pipe(Effect.mapError(error => failed(error.message)))
      yield* handle.unref.pipe(Effect.mapError(error => failed(error.message)))
      const exit = yield* handle.exitCode.pipe(
        Effect.timeoutOption(Duration.millis(options.timeoutMillis)),
        Effect.mapError(error => failed(error.message)),
      )
      if (Option.isNone(exit)) return
      if (exit.value !== 0)
        return yield* refused(`${program} exited with ${exit.value}`, 'Open the folder yourself; the message names the program that failed.')
    }),
  )
}
