import { Effect, FileSystem, Path, PlatformError } from 'effect'

/** Every regular file under one directory: `[key, bytes]` keyed by its `/`-prefixed path and sorted, so a build and its
 * reader see the same order and two builds of one tree write the same map. Shared by the build (`apps/cli/*-assets.ts`)
 * and the binary that serves the files it embedded (`commands/setup-bridge-assets.ts`). */
export const readAssetFiles = (options: {
  readonly directory: string
}): Effect.Effect<Array<readonly [string, Uint8Array]>, PlatformError.PlatformError, FileSystem.FileSystem | Path.Path> =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const files: Array<readonly [string, Uint8Array]> = []
    const walk = (relative: string): Effect.Effect<void, PlatformError.PlatformError, FileSystem.FileSystem | Path.Path> =>
      Effect.gen(function* () {
        for (const entry of (yield* fs.readDirectory(path.join(options.directory, relative))).sort()) {
          const child = relative === '' ? entry : `${relative}/${entry}`
          const absolute = path.join(options.directory, child)
          // The entry itself, not what an alias points at: only a real directory is descended and only a real file is read,
          // so a link inside the tree never adds a key the build would serve under a name nothing asked for.
          const info = yield* fs.lstat(absolute)
          if (info.type === 'Directory') yield* walk(child)
          else if (info.type === 'File') files.push([`/${child}`, yield* fs.readFile(absolute)])
        }
      })
    yield* walk('')
    return files.toSorted(([left], [right]) => (left < right ? -1 : 1))
  })

/** One file as an embedded map carries it: gzip through the platform stream, then base64 in the caller. */
export const gzip = (bytes: Uint8Array) =>
  Effect.promise(() => new Response(new Blob([new Uint8Array(bytes)]).stream().pipeThrough(new CompressionStream('gzip'))).arrayBuffer()).pipe(
    Effect.map(buffer => new Uint8Array(buffer)),
  )
