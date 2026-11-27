import { Effect, FileSystem, Option, Path, Schema } from 'effect'
import { Base64 } from 'effect/encoding'
import { readAssetFiles } from '../asset-files.ts'
import { embeddedSetupAssets } from '../setup-embedded-assets.ts'

/**
 * The setup app's files for `mao setup --web`, in this order: the map a binary carries (`setup-embedded-assets.ts`,
 * rewritten by `apps/cli/build.ts`), then `apps/setup/dist` beside a checkout, then nothing. Nothing is the docs profile
 * builder's case: the command has always served it, and it stays the fallback while the setup app is built elsewhere.
 */

export interface SetupAssetFiles {
  /** `binary` is the map this build inlined; `checkout` is `apps/setup/dist` beside the sources. */
  readonly source: 'binary' | 'checkout'
  readonly files: ReadonlyMap<string, Uint8Array>
}

/** The setup app's files could not be decoded: the recovery is a rebuild, never an empty page. */
class SetupAppAssetsFailure extends Schema.TaggedError<SetupAppAssetsFailure>()('SetupAppAssetsFailure', {
  message: Schema.String,
  hint: Schema.String,
}) {}

const gunzip = (bytes: Uint8Array) =>
  Effect.tryPromise(() => new Response(new Blob([new Uint8Array(bytes)]).stream().pipeThrough(new DecompressionStream('gzip'))).arrayBuffer()).pipe(
    Effect.map(buffer => new Uint8Array(buffer)),
    Effect.mapError(
      cause =>
        new SetupAppAssetsFailure({
          message: `the setup app embedded in this binary is not a gzip stream: ${cause.message}`,
          hint: 'Rebuild it with node apps/cli/build.ts; until then use the docs profile builder at /builder/.',
        }),
    ),
  )

/** The map the build inlined, decoded once; `none` when this artifact carries none (a source run). */
export const decodeEmbeddedSetupAssets = (embedded: Record<string, string> | null): Effect.Effect<Option.Option<SetupAssetFiles>, SetupAppAssetsFailure> =>
  Effect.gen(function* () {
    if (embedded === null) return Option.none()
    const files = new Map<string, Uint8Array>()
    for (const [key, encoded] of Object.entries(embedded)) {
      const compressed = Base64.decode(encoded)
      if (compressed._tag === 'Failure')
        return yield* new SetupAppAssetsFailure({
          message: `the setup app embedded in this binary has a malformed entry (${key})`,
          hint: 'Rebuild it with node apps/cli/build.ts; until then use the docs profile builder at /builder/.',
        })
      files.set(key, yield* gunzip(compressed.success))
    }
    return Option.some({ source: 'binary' as const, files })
  })

/** `apps/setup/dist` beside the sources, when a checkout built one; `none` keeps the docs builder as the fallback. */
const readCheckoutSetupAssets = (options: {
  readonly directory: string
}): Effect.Effect<Option.Option<SetupAssetFiles>, SetupAppAssetsFailure, FileSystem.FileSystem | Path.Path> =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const unreadable = yield* fs.exists(options.directory).pipe(
      Effect.mapError(
        cause =>
          new SetupAppAssetsFailure({
            message: `cannot read the setup app's build (${options.directory}): ${cause.message}`,
            hint: 'Rebuild it with node apps/setup/src/build.ts, then node apps/cli/build.ts.',
          }),
      ),
    )
    if (!unreadable) return Option.none()
    const files = yield* readAssetFiles({ directory: options.directory }).pipe(
      Effect.mapError(
        cause =>
          new SetupAppAssetsFailure({
            message: `cannot read the setup app's build (${options.directory}): ${cause.message}`,
            hint: 'Rebuild it with node apps/setup/src/build.ts, then node apps/cli/build.ts.',
          }),
      ),
    )
    if (files.length === 0) return Option.none()
    return Option.some({ source: 'checkout' as const, files: new Map(files) })
  })

/** The setup app this process can serve: the embedded map first (a binary has no checkout), then the checkout's dist. */
export const loadSetupAssets = (options: {
  readonly directory: string
  readonly embedded?: Record<string, string> | null
}): Effect.Effect<Option.Option<SetupAssetFiles>, SetupAppAssetsFailure, FileSystem.FileSystem | Path.Path> =>
  Effect.gen(function* () {
    const embedded = yield* decodeEmbeddedSetupAssets(options.embedded === undefined ? embeddedSetupAssets : options.embedded)
    if (Option.isSome(embedded)) return embedded
    return yield* readCheckoutSetupAssets({ directory: options.directory })
  })
