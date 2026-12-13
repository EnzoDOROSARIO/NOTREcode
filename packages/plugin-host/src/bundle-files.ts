import { Effect, type FileSystem, type Path } from 'effect'

/**
 * A file the CLI build writes beside its bundle (`dist/isolation/*`), found from `import.meta.url`. A bundled module lives
 * in `dist/chunks/`, so the search walks up three directories: the build output is one of them. Answers `undefined` in a
 * checkout, where the source files beside the packages are what the caller uses. The services are arguments, so resolving
 * a path adds no requirement to the caller's effect.
 */
export const findNearbyFile = (fs: FileSystem.FileSystem, path: Path.Path, relative: string) =>
  Effect.gen(function* () {
    const start = yield* path.fromFileUrl(new URL(import.meta.url)).pipe(Effect.orElseSucceed(() => ''))
    if (start === '') return undefined
    let directory = path.dirname(start)
    for (let up = 0; up < 3; up += 1) {
      const candidate = path.join(directory, relative)
      if (yield* fs.exists(candidate).pipe(Effect.orElseSucceed(() => false))) return candidate
      directory = path.dirname(directory)
    }

    return undefined
  })
