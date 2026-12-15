import { WindowsEnvironment } from '@notrecode/host/windows-environment'
import { Config, Effect, FileSystem, Option, Path, PlatformError } from 'effect'

/**
 * The first executable a bare command name resolves to on this process's `PATH`, and `None` when it is not installed. The
 * same rule a shell uses for a command a person typed: a regular file with an execute bit, in `PATH` order, never a
 * directory or a broken link. Windows has no execute bit: there a name resolves the way `cmd.exe` resolves it, as typed
 * when its extension is in `PATHEXT`, else with each `PATHEXT` extension in turn (`claude` is `claude.exe`, `codex` is
 * the npm shim `codex.cmd`).
 */
export const findOnPath = (deps: { readonly fs: FileSystem.FileSystem; readonly path: Path.Path }) =>
  Effect.fnUntraced(function* (command: string) {
    const windows = deps.path.sep === '\\'
    const isExecutable = (candidate: string) =>
      deps.fs.stat(candidate).pipe(
        Effect.map(metadata => runnable(metadata, windows)),
        Effect.catchIf(
          error => error.reason._tag === 'NotFound',
          () => Effect.succeed(false),
        ),
        // A loop or a permission error on one PATH entry is not the command: the next entry is still checked.
        Effect.catchIf(PlatformError.isPlatformError, () => Effect.succeed(false)),
      )
    const variable = (name: string) =>
      Effect.map(
        Effect.orElseSucceed(Config.option(Config.String(name)), () => Option.none<string>()),
        Option.getOrElse(() => ''),
      )
    const searchPath = yield* variable('PATH')
    const separator = windows ? ';' : ':'
    const directories = [
      ...new Set(
        searchPath
          .split(separator)
          .filter(directory => directory.length > 0)
          .map(directory => deps.path.resolve(directory)),
      ),
    ].slice(0, 256)
    const names = windows ? WindowsEnvironment.executableNames(command, yield* variable('PATHEXT')) : [command]
    const candidates = directories.flatMap(directory => names.map(name => deps.path.join(directory, name)))
    return yield* Effect.findFirst(candidates, isExecutable)
  })

/** A file a shell would start: a regular file with an execute bit, or any regular file on Windows, which has none. */
const runnable = (metadata: FileSystem.File.Info, windows: boolean): boolean => metadata.type === 'File' && (windows || (Number(metadata.mode) & 0o111) !== 0)

/**
 * The pieces of `findOnPath` for a caller that walks `PATH` itself (a version inventory fingerprints every candidate):
 * which names a bare command has on this platform, and whether a file is one a shell would start.
 */
export class PathLookup {
  /** `[command]` on macOS and Linux; on Windows the names `cmd.exe` tries, from `PATHEXT`. */
  static readonly names = (command: string, options: { readonly windows: boolean; readonly pathExt: string }): ReadonlyArray<string> =>
    options.windows ? WindowsEnvironment.executableNames(command, options.pathExt) : [command]
  static readonly runnable = runnable
}
