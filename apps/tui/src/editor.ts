import * as NodeServices from '@effect/platform-node/NodeServices'
import { PortablePlatform } from '@notrecode/host/portable-platform'
import { Effect, FileSystem, Path } from 'effect'
import { ChildProcess, ChildProcessSpawner } from 'effect/process'

/**
 * `ctrl+g` hands the composer's draft to the person's own editor: the file holds the draft, the editor owns the terminal
 * while it runs, and what it saved comes back as the draft. This is the round trip Claude Code has; the terminal only
 * routes the key, the editing is the editor's.
 */
export type EditorOutcome = { readonly _tag: 'Edited'; readonly text: string } | { readonly _tag: 'Failed'; readonly message: string; readonly hint: string }

/** What every failure here carries: the person has no draft to recover, only a variable to set. */
const hint = 'Set VISUAL or EDITOR to an editor on PATH, then press ctrl+g again.'

/** The editor a variable names, or undefined for one that cannot run anything: unset or blank. */
const named = (value: string | undefined): string | undefined => {
  const command = value?.trim()
  return command === undefined || command === '' ? undefined : command
}

/** `$VISUAL`, then `$EDITOR`, then `vi`: the first variable that names an editor wins. */
const editorCommand = (env: Readonly<Record<string, string | undefined>>): string => named(env['VISUAL']) ?? named(env['EDITOR']) ?? 'vi'

const failed = (message: string): EditorOutcome => ({ _tag: 'Failed', message, hint })

/**
 * The draft in the editor the environment names, and the edit back. The file is a temporary one, removed whatever the
 * editor did; exactly one trailing newline is dropped, since every editor writes one and the composer never asked for it.
 */
export const openEditor = Effect.fn('tui editor open')(function* (input: {
  readonly text: string
  readonly env: Readonly<Record<string, string | undefined>>
}) {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
  const command = editorCommand(input.env)
  // Never under the home: a draft is the person's unsent text, and the file goes as soon as the editor is done with it.
  const made = yield* Effect.result(fs.makeTempDirectory({ prefix: 'notre-tui-draft-' }))
  if (made._tag === 'Failure') return failed(made.failure.message)
  const directory = made.success
  const file = path.join(directory, 'draft.md')
  const edited = Effect.gen(function* () {
    yield* fs.writeFileString(file, input.text)
    const code = yield* spawner.exitCode(
      ChildProcess.make('/bin/sh', ['-c', `${command} "$1"`, 'notre-tui-edit', file], {
        stdin: 'inherit',
        stdout: 'inherit',
        stderr: 'inherit',
        extendEnv: true,
      }),
    )
    if (code !== 0) return failed(`${command} exited with ${code}; the draft is unchanged`)
    const text = yield* fs.readFileString(file)

    return { _tag: 'Edited', text: text.endsWith('\n') ? text.slice(0, -1) : text } as const
  })
  return yield* Effect.ensuring(
    // A spawn or file error is the person's editor, not a kernel failure: the outcome carries its message.
    edited.pipe(Effect.catch(error => Effect.succeed(failed(error.message)))),
    fs.remove(directory, { recursive: true, force: true }).pipe(Effect.ignore),
  )
})

/**
 * `openEditor` bound to this process: the loop holds stdin in raw mode and reads it while a frame is up, so the editor
 * is handed a cooked terminal with nothing pulling at its input, and the loop takes it back when the editor exits.
 */
export const processEditor =
  (env: Readonly<Record<string, string | undefined>>) =>
  (text: string): Effect.Effect<EditorOutcome> =>
    Effect.acquireUseRelease(
      Effect.sync(() => {
        process.stdin.setRawMode?.(false)
        process.stdin.pause()
      }),
      () => openEditor({ text, env }).pipe(Effect.provide(PortablePlatform.layer(NodeServices.layer))),
      () =>
        Effect.sync(() => {
          process.stdin.setRawMode?.(true)
          process.stdin.resume()
        }),
    )
