import { Effect, type FileSystem, type Path } from 'effect'

/** Where a file a launched CLI reads is kept, and the services that write it. */
export interface LaunchFileHome {
  readonly fs: FileSystem.FileSystem
  readonly path: Path.Path
  /** The installation's home; its `shell` folder holds these files. */
  readonly home: string
}

/** What a launch on this machine adds to its CLI: options, and defaults for its environment. */
export interface LocalLaunch {
  readonly args: ReadonlyArray<string>
  readonly environment: Readonly<Record<string, string>>
}

export const plainLaunch: LocalLaunch = { args: [], environment: {} }

/** A file NOTREcode writes for a CLI it launches on this machine. */
export class LaunchFiles {
  /**
   * The file's path, written when it is missing or differs. Asked before each launch, since a CLI that cannot read a file
   * it was given may refuse to work. It is moved into place, so a CLI reading it at that moment sees all of it.
   */
  static put(input: LaunchFileHome & { readonly name: string; readonly content: string }) {
    const { fs, path, name, content } = input
    const directory = path.join(input.home, 'shell')
    const file = path.join(directory, name)
    const write = Effect.scoped(
      Effect.gen(function* () {
        yield* fs.makeDirectory(directory, { recursive: true })
        const staging = yield* fs.makeTempDirectoryScoped({ directory, prefix: 'staging-' })
        const staged = path.join(staging, name)
        yield* fs.writeFileString(staged, content)
        yield* fs.rename(staged, file)
      }),
    )

    return fs.readFileString(file).pipe(
      Effect.orElseSucceed(() => null),
      Effect.flatMap(current => (current === content ? Effect.void : write)),
      Effect.as(file),
    )
  }
}
