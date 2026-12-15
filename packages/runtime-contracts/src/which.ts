import { Config, Effect, FileSystem, Option, Path, PlatformError } from 'effect'

/** What Windows starts a bare name with, when `PATHEXT` is unset. */
const defaultPathExtensions = ['.COM', '.EXE', '.BAT', '.CMD']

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
        Effect.map(metadata => metadata.type === 'File' && (windows || (Number(metadata.mode) & 0o111) !== 0)),
        Effect.catchIf(
          error => error.reason._tag === 'NotFound',
          () => Effect.succeed(false),
        ),
        // A loop or a permission error on one PATH entry is not the command: the next entry is still checked.
        Effect.catchIf(PlatformError.isPlatformError, () => Effect.succeed(false)),
      )
    const variable = (name: string) => Effect.map(Effect.orElseSucceed(Config.option(Config.String(name)), () => Option.none<string>()), Option.getOrElse(() => ''))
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
    const names = windows ? windowsNames(command, yield* variable('PATHEXT')) : [command]
    const candidates = directories.flatMap(directory => names.map(name => deps.path.join(directory, name)))
    return yield* Effect.findFirst(candidates, isExecutable)
  })

/** The file names a bare `command` may have on Windows, in the order `cmd.exe` tries them. */
const windowsNames = (command: string, pathExt: string): ReadonlyArray<string> => {
  const listed = pathExt
    .split(';')
    .map(extension => extension.trim().toUpperCase())
    .filter(extension => extension.startsWith('.'))
  const extensions = listed.length > 0 ? listed : defaultPathExtensions
  const dot = command.lastIndexOf('.')
  const typed = dot > 0 ? command.slice(dot).toUpperCase() : ''
  return typed !== '' && extensions.includes(typed) ? [command] : extensions.map(extension => `${command}${extension.toLowerCase()}`)
}
