import { Effect, FileSystem, Option, Path, PlatformError, Schema } from 'effect'
import { Base64 } from 'effect/encoding'
import { ChildProcess, ChildProcessSpawner } from 'effect/process'
import { gzip, readAssetFiles } from './src/asset-files.ts'

/**
 * The local setup app (`apps/setup/dist`) and the docs profile builder (`docs/site/dist/builder`) as a `mao` artifact
 * carries them: every file gzipped and base64-encoded, so the release binary serves both pages with no checkout beside
 * it. `apps/cli/build.ts` inlines this map into `apps/cli/src/setup-embedded-assets.ts`, the placeholder
 * `commands/setup-bridge-assets.ts` reads before the disk.
 *
 * A checkout without `apps/setup` skips this: `mao setup --web` then serves the docs profile builder it always served.
 * Once the app is in the tree its build is required, so a release never ships a binary that answers `GET /` with nothing.
 * The builder rides under `/builder`, so `mao setup --web --page builder` is a page an install has too; a checkout that
 * never built the site carries none, and that command keeps its `node --run docs:build` hint.
 */

export interface SetupAssets {
  /** `{ "/index.html": "<base64 of the gzip>" }`, sorted so two builds of one dist write the same map. */
  readonly assets: Record<string, string>
  readonly files: number
  /** What the map costs once decoded: the gzip bytes before base64, for the build log. */
  readonly gzipBytes: number
}

/** The setup app could not be built or read; the recovery is a rebuild, so the hint names the command. */
class SetupAssetsFailure extends Schema.TaggedError<SetupAssetsFailure>()('SetupAssetsFailure', {
  message: Schema.String,
  hint: Schema.String,
}) {}

const failure = (message: string): SetupAssetsFailure =>
  new SetupAssetsFailure({
    message,
    hint: 'Rebuild the setup app with node apps/setup/src/build.ts, then node apps/cli/build.ts, so the binary carries it.',
  })

const readFailure = (error: PlatformError.PlatformError): SetupAssetsFailure =>
  new SetupAssetsFailure({
    message: `cannot read the setup app's build: ${error.message}`,
    hint: 'Rebuild it with node apps/setup/src/build.ts, then node apps/cli/build.ts, so the binary carries it.',
  })

/**
 * Every regular file under `directory`, gzipped and encoded, keyed by its `/`-prefixed path (`prefix` puts a subtree
 * where the server asks for it); `none` when it is not built.
 */
const readSetupAssets = (options: {
  readonly directory: string
  readonly prefix?: string
}): Effect.Effect<Option.Option<SetupAssets>, SetupAssetsFailure, FileSystem.FileSystem | Path.Path> =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    if (!(yield* fs.exists(options.directory).pipe(Effect.mapError(readFailure)))) return Option.none()
    const files = yield* readAssetFiles({ directory: options.directory }).pipe(Effect.mapError(readFailure))
    const assets: Record<string, string> = {}
    let gzipBytes = 0
    for (const [key, bytes] of files) {
      const compressed = yield* gzip(bytes)
      gzipBytes += compressed.byteLength
      assets[`${options.prefix ?? ''}${key}`] = Base64.encode(compressed)
    }
    return Option.some({ assets, files: files.length, gzipBytes })
  })

/** The map one artifact carries, from the two builds it reads. */
export class SetupAssetMap {
  /**
   * The setup app's build, plus the docs profile builder's own build under `/builder`. `none` only when the app is not
   * built — a checkout without a built site still produces a binary, it just has no builder page.
   */
  static collect(options: {
    readonly app: string
    readonly builder: string
  }): Effect.Effect<Option.Option<SetupAssets>, SetupAssetsFailure, FileSystem.FileSystem | Path.Path> {
    return Effect.gen(function* () {
      const app = yield* readSetupAssets({ directory: options.app })
      if (Option.isNone(app)) return Option.none()
      const builder = yield* readSetupAssets({ directory: options.builder, prefix: '/builder' })
      if (Option.isNone(builder)) return app
      return Option.some({
        assets: { ...app.value.assets, ...builder.value.assets },
        files: app.value.files + builder.value.files,
        gzipBytes: app.value.gzipBytes + builder.value.gzipBytes,
      })
    })
  }
}

/**
 * Build `apps/setup` with its own script (the way `prepareWebAssets` builds the web UI), then read it and the builder.
 * No `apps/setup` package in this checkout is not a failure: the setup web command keeps serving the docs profile
 * builder from the disk.
 */
export const prepareSetupAssets = (options: {
  readonly root: string
}): Effect.Effect<Option.Option<SetupAssets>, SetupAssetsFailure, FileSystem.FileSystem | Path.Path | ChildProcessSpawner.ChildProcessSpawner> =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
    const app = path.join(options.root, 'apps', 'setup')
    if (!(yield* fs.exists(path.join(app, 'package.json')).pipe(Effect.mapError(readFailure)))) return Option.none()
    const script = path.join(app, 'src', 'build.ts')
    if (!(yield* fs.exists(script).pipe(Effect.mapError(readFailure))))
      return yield* new SetupAssetsFailure({
        message: `the setup app has no build script (${script} is missing)`,
        hint: 'apps/setup needs src/build.ts to produce dist/ for the binary; add it there, then rebuild the CLI.',
      })
    yield* spawner
      .exitCode(ChildProcess.make(globalThis.process.execPath, [script], { cwd: options.root, stdout: 'inherit', stderr: 'inherit', stdin: 'ignore' }))
      .pipe(
        Effect.mapError(() => failure('the setup app build could not start')),
        Effect.filterOrFail(
          code => code === 0,
          () => failure('the setup app build failed'),
        ),
      )
    return yield* SetupAssetMap.collect({
      app: path.join(app, 'dist'),
      builder: path.join(options.root, 'docs', 'site', 'dist', 'builder'),
    }).pipe(Effect.filterOrFail(Option.isSome, () => failure('the setup app built nothing: apps/setup/dist is missing or empty')))
  })

/** The one module the build replaces: `setup-embedded-assets.ts` exports the placeholder `null`, and this `load` hook
 * answers it with the generated map. The rest of the graph is untouched. Narrowed to the two fields it sets so the map is
 * readable in a test without rolldown's hook union. */
export interface SetupAssetsHook {
  readonly name: string
  readonly load: (id: string) => string | null
}

export const setupAssetsPlugin = (assets: SetupAssets): SetupAssetsHook => ({
  name: 'mao-setup-assets',
  load(id) {
    if (!id.replaceAll('\\', '/').endsWith('/apps/cli/src/setup-embedded-assets.ts')) return null
    return `export const embeddedSetupAssets = ${JSON.stringify(assets.assets)}\n`
  },
})
