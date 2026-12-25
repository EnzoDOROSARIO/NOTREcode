import { ParsedCommand } from '@notrecode/host'
import { Effect, type FileSystem } from 'effect'
import type { ChildProcessSpawner } from 'effect/process'

interface Deps {
  readonly fs: FileSystem.FileSystem
  readonly spawner: ChildProcessSpawner.ChildProcessSpawner['Service']
}

/** `p<pid>`, `c<command>` and `n<folder>` lines, one group per process, as `lsof -F pcn` prints them. */
const parse = (output: string) => {
  const found: Array<{ readonly pid: string; readonly command: string; readonly folder: string }> = []
  let pid = ''
  let command = ''
  for (const line of output.split('\n')) {
    const value = line.slice(1)
    if (line.startsWith('p')) {
      pid = value
      command = ''
    }
    if (line.startsWith('c')) command = value
    if (line.startsWith('n')) found.push({ pid, command, folder: value })
  }

  return found
}

/**
 * The processes whose working folder is `folder` or below it, in the words a refusal shows. The system names a folder by
 * its real path, so both names are compared. A list that cannot be read is itself a holder: nobody can then tell
 * whether something works there, and the folder stays.
 */
const workingIn = Effect.fn('workspace folder processes')(function* (deps: Deps, folder: string) {
  const real = yield* deps.fs.realPath(folder).pipe(Effect.orElseSucceed(() => folder))
  const isInside = (cwd: string) => [folder, real].some(root => cwd === root || cwd.startsWith(`${root}/`))

  return yield* deps.spawner.string(ParsedCommand.make('lsof', ['-a', '-d', 'cwd', '-Fpcn'], { stdin: 'ignore' })).pipe(
    Effect.map(output => {
      const processes = parse(output)
      // This process has a working folder too, so an empty answer is a list that was not read.
      if (processes.length === 0) return ['nobody can tell which processes work in it (lsof listed none; check that it is installed)']
      return processes.filter(found => isInside(found.folder)).map(found => `${found.command} (process ${found.pid}) works in ${found.folder}`)
    }),
    Effect.catch(error => Effect.succeed([`nobody can tell which processes work in it (lsof failed: ${error.message}; check that it is installed)`])),
  )
})

export class FolderProcesses {
  static readonly workingIn = workingIn
}
