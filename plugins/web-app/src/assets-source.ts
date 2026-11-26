import { Effect, FileSystem, Option, Path, Result, Schema } from 'effect'
import { Base64 } from 'effect/encoding'
import { embeddedAssets } from './embedded-assets.ts'

/**
 * The static files of the web UI, gzipped once: the route sends the gzip as-is when the browser accepts it and
 * decompresses otherwise. Two sources, in this order: the map a binary carries (`embedded-assets.ts`, rewritten by
 * `apps/cli/build.ts`), then `apps/web/dist` read from disk. A source checkout has no embedded map; a built binary has no
 * dist. Neither means the UI was never built, and the route answers 503 with the command.
 *
 * Loaded once per process: the files never change under a running server, and a request must not read the disk twice.
 */

export interface WebAsset {
  /** The file's bytes, gzip-compressed. */
  readonly gz: Uint8Array
}

export type WebAssets = ReadonlyMap<string, WebAsset>

/** A static file that cannot be served as itself: the build produced it wrong, so rebuilding is the recovery. */
export class WebAssetsFailure extends Schema.TaggedError<WebAssetsFailure>()('WebAssetsFailure', {
  message: Schema.String,
  hint: Schema.String,
}) {}

const corruptAsset = (message: string) =>
  new WebAssetsFailure({ message, hint: 'Rebuild the UI with node apps/web/src/build.ts (a binary: node apps/cli/build.ts), then restart.' })

/** The route's paths, never the module's own: absolute, no `.` or `..` segment. */
const normalizePath = (path: string): string => {
  const trimmed = path.startsWith('/') ? path : `/${path}`
  return trimmed.replace(/\/\.\//gu, '/')
}

const gzip = (bytes: Uint8Array) =>
  Effect.promise(() => new Response(new Blob([new Uint8Array(bytes)]).stream().pipeThrough(new CompressionStream('gzip'))).arrayBuffer()).pipe(
    Effect.map(buffer => new Uint8Array(buffer)),
  )

/** Either alphabet, so a producer that emits base64 or base64url still decodes. */
const decodeEmbedded = (assets: Record<string, string>): Effect.Effect<WebAssets, WebAssetsFailure> =>
  Effect.gen(function* () {
    const map = new Map<string, WebAsset>()
    for (const [path, encoded] of Object.entries(assets)) {
      const decoded = Base64.decode(encoded.replace(/-/gu, '+').replace(/_/gu, '/'))
      if (Result.isFailure(decoded)) return yield* corruptAsset(`the embedded web asset ${path} is not base64: ${decoded.failure.message}`)
      map.set(normalizePath(path), { gz: decoded.success })
    }
    return map
  })

/** Every regular file under `directory`, keyed by its `/`-prefixed path; `None` when the directory does not exist. */
export const loadAssetsFrom = (directory: string): Effect.Effect<Option.Option<WebAssets>, unknown, FileSystem.FileSystem | Path.Path> =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    if (!(yield* fs.exists(directory))) return Option.none()
    const map = new Map<string, WebAsset>()
    const walk = (relative: string): Effect.Effect<void, unknown, FileSystem.FileSystem | Path.Path> =>
      Effect.gen(function* () {
        const entries = yield* fs.readDirectory(path.join(directory, relative))
        for (const entry of entries) {
          const child = relative === '' ? entry : `${relative}/${entry}`
          const absolute = path.join(directory, child)
          const info = yield* fs.stat(absolute)
          if (info.type === 'Directory') yield* walk(child)
          else map.set(`/${child}`, { gz: yield* gzip(yield* fs.readFile(absolute)) })
        }
      })
    yield* walk('')
    return Option.some(map)
  })

const load = Effect.gen(function* () {
  if (embeddedAssets !== null) return Option.some(yield* decodeEmbedded(embeddedAssets))
  const path = yield* Path.Path
  return yield* loadAssetsFrom(yield* path.fromFileUrl(new URL('../../../apps/web/dist', import.meta.url)))
})

let cached: Option.Option<WebAssets> | undefined

/** The UI's assets, read once per process: the embedded map in a binary, else a source checkout's `apps/web/dist`. */
export const loadWebAssets: Effect.Effect<Option.Option<WebAssets>, unknown, FileSystem.FileSystem | Path.Path> = Effect.suspend(() =>
  cached === undefined ? load.pipe(Effect.tap(assets => Effect.sync(() => (cached = assets)))) : Effect.succeed(cached),
)
