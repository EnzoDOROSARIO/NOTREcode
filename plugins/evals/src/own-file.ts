import { Effect, type FileSystem, Option, type Path } from 'effect'

/**
 * The real path of a regular file that belongs to a run's folder, or none. The agent under test wrote the folder, so a
 * link in it may point at any file of the machine: following one would store that file and send its text to the judge.
 */
export const ownFile = (services: { readonly fs: FileSystem.FileSystem; readonly path: Path.Path }, folder: string, name: string) =>
  Effect.gen(function* () {
    const root = yield* services.fs.realPath(folder)
    const real = yield* services.fs.realPath(services.path.join(root, name))
    if (!real.startsWith(`${root}${services.path.sep}`)) return Option.none<string>()
    const info = yield* services.fs.stat(real)

    return info.type === 'File' ? Option.some(real) : Option.none<string>()
  }).pipe(Effect.orElseSucceed(() => Option.none<string>()))
