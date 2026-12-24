import { Effect, type FileSystem } from 'effect'
import { ChildProcess, type ChildProcessSpawner } from 'effect/process'

interface CloneInput {
  readonly fs: FileSystem.FileSystem
  readonly spawner: ChildProcessSpawner.ChildProcessSpawner['Service']
  readonly platform: string
}

/** How many names one `cp` takes: thousands of chunks in a few processes, far under the length a command line may have. */
const namesPerCopy = 500

const cloneOr = <E>(input: CloneInput, args: ReadonlyArray<string>, plain: Effect.Effect<void, E>) => {
  if (input.platform !== 'darwin') return plain

  return input.spawner.exitCode(ChildProcess.make('/bin/cp', [...args], { stdin: 'ignore', stdout: 'ignore', stderr: 'ignore' })).pipe(
    Effect.catch(() => Effect.succeed(1)),
    Effect.flatMap(code => (code === 0 ? Effect.void : plain)),
  )
}

const file = (input: CloneInput, from: string, to: string) => cloneOr(input, ['-c', from, to], input.fs.copyFile(from, to))

const files = (input: CloneInput, names: ReadonlyArray<string>, from: string, to: string) => {
  const batches = Array.from({ length: Math.ceil(names.length / namesPerCopy) }, (_, at) => names.slice(at * namesPerCopy, (at + 1) * namesPerCopy))

  return Effect.forEach(
    batches,
    batch =>
      cloneOr(
        input,
        ['-c', ...batch.map(name => `${from}/${name}`), `${to}/`],
        Effect.forEach(batch, name => input.fs.copyFile(`${from}/${name}`, `${to}/${name}`), { discard: true }),
      ),
    { discard: true },
  )
}

const folder = (input: CloneInput, from: string, to: string) =>
  Effect.andThen(input.fs.makeDirectory(to, { recursive: true }), cloneOr(input, ['-cR', `${from}/.`, to], input.fs.copy(from, to, { overwrite: true })))

/**
 * A copy that shares the source's blocks where the file system can, so it takes no disk until one side changes. macOS
 * clones only when asked (`cp -c`, a full copy where the volume cannot): Node's `copyFile` writes every byte there, even
 * with `COPYFILE_FICLONE`. Elsewhere, and when `cp` fails, it is the file system's own copy.
 */
export class ClonedCopy {
  static readonly file = file
  /** The named files of one folder into another that exists. */
  static readonly files = files
  /** Merges a folder into `to`: `<from>/.` names what it holds, where the bare name would nest inside a folder already there. */
  static readonly folder = folder
}
