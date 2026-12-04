import { Effect } from 'effect'
import { ChildProcess, type ChildProcessSpawner } from 'effect/process'
import { RevealRefused } from './contracts.ts'

/** One file manager invocation: an absolute program and its arguments, never a shell line. */
interface RevealCommand {
  readonly command: string
  readonly args: ReadonlyArray<string>
}

/**
 * Show in Finder (DSH's image menu and file references, owner rounds 12 and 13): the file selected in the platform's
 * file manager, or its folder where the manager cannot select one (`xdg-open` on Linux opens whatever the desktop maps
 * folders to). `fs.reveal` and `artifacts.reveal` both open it through here.
 */
export class Reveal {
  static readonly command = (options: { readonly platform: string; readonly file: string; readonly folder: string }): RevealCommand => {
    if (options.platform === 'darwin') return { command: '/usr/bin/open', args: ['-R', options.file] }
    if (options.platform === 'win32') return { command: 'C:\\Windows\\explorer.exe', args: [`/select,${options.file}`] }
    return { command: '/usr/bin/xdg-open', args: [options.folder] }
  }

  /** Runs the command and waits for its exit; a missing program or a failed exit is a `no-file-manager` refusal. */
  static readonly run = Effect.fn('file manager open')(function* (spawner: ChildProcessSpawner.ChildProcessSpawner['Service'], command: RevealCommand) {
    const refused = (detail: string) =>
      new RevealRefused({
        reason: 'no-file-manager',
        message: `${command.command} could not show the file: ${detail}`,
        hint: 'Open the folder yourself; the message names the program that failed.',
      })
    const code = yield* Effect.scoped(
      Effect.flatMap(
        spawner.spawn(ChildProcess.make(command.command, command.args, { stdin: 'ignore', stdout: 'ignore', stderr: 'ignore' })),
        handle => handle.exitCode,
      ),
    ).pipe(Effect.mapError(error => refused(error.message)))
    if (code !== 0) return yield* refused(`it exited with ${code}`)
  })
}
