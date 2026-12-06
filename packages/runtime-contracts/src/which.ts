import { Config, Effect, FileSystem, Option, Path, PlatformError } from 'effect'

/**
 * The first executable a bare command name resolves to on this process's `PATH`, and `None` when it is not installed. The
 * same rule a shell uses for a command a person typed: a regular file with an execute bit, in `PATH` order, never a
 * directory or a broken link.
 */
export const findOnPath = (deps: { readonly fs: FileSystem.FileSystem; readonly path: Path.Path }) =>
  Effect.fnUntraced(function* (command: string) {
    const isExecutable = (candidate: string) =>
      deps.fs.stat(candidate).pipe(
        Effect.map(metadata => metadata.type === 'File' && (Number(metadata.mode) & 0o111) !== 0),
        Effect.catchIf(
          error => error.reason._tag === 'NotFound',
          () => Effect.succeed(false),
        ),
        // A loop or a permission error on one PATH entry is not the command: the next entry is still checked.
        Effect.catchIf(PlatformError.isPlatformError, () => Effect.succeed(false)),
      )
    const searchPath = Option.getOrElse(() => '')(yield* Effect.orElseSucceed(Config.option(Config.String('PATH')), () => Option.none<string>()))
    const separator = deps.path.sep === '\\' ? ';' : ':'
    const directories = [
      ...new Set(
        searchPath
          .split(separator)
          .filter(directory => directory.length > 0)
          .map(directory => deps.path.resolve(directory)),
      ),
    ].slice(0, 256)
    const candidates = directories.map(directory => deps.path.join(directory, command))
    return yield* Effect.findFirst(candidates, isExecutable)
  })
