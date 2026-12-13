import { Effect, FileSystem, Option, Path, Schema } from 'effect'
import * as Digest from 'effect/crypto/Digest'
import { DshCompatError } from './contracts.ts'
import { DshNaming } from './naming.ts'
import { DshProfile } from './profile.ts'

const Exports = Schema.Record(Schema.String, Schema.Union([Schema.String, Schema.Record(Schema.String, Schema.Unknown)]))

const PackageJson = Schema.Struct({
  name: Schema.NonEmptyString,
  version: Schema.optionalKey(Schema.String),
  main: Schema.optionalKey(Schema.String),
  exports: Schema.optionalKey(Exports),
})

/** The runner's spec (`dsh.json` in the generated plugin directory): everything the child needs, nothing secret. */
export const RunnerSpec = Schema.Struct({
  plugin: Schema.Struct({ id: Schema.String, version: Schema.String }),
  package: Schema.Struct({ name: Schema.String, version: Schema.String, root: Schema.String }),
  module: Schema.String,
  cordis: Schema.String,
  entry: Schema.NullOr(Schema.String),
  config: Schema.Record(Schema.String, Schema.Json),
  guardOperations: Schema.Array(Schema.String),
  forwardEvents: Schema.Boolean,
  typert: Schema.NullOr(Schema.String),
})
export type RunnerSpec = typeof RunnerSpec.Type

/** What reading a DSH package directory finds before anything runs. */
export interface DshPackage {
  readonly root: string
  readonly name: string
  readonly version: string
  /** The Host module (`dist/index.js`), or none for a package with no Host entry. */
  readonly module: Option.Option<string>
  /** The plugin's own copy of `@deepseek-ai/cordis`, resolved through its `node_modules`. */
  readonly cordis: Option.Option<string>
  /** The client entry (`exports["./client"]`): a React half notrecode does not mount. */
  readonly client: Option.Option<string>
  /** A generated Typert `./remote` artifact (native DSH packages). */
  readonly typert: Option.Option<string>
  /** Its Loader row id from its own `cordis.patch.yml`, which dshx requires to equal its settings namespace. */
  readonly entry: string | null
  /** Native rows its `cordis.patch.yml` disables. */
  readonly disables: ReadonlyArray<string>
  /** SHA-256 of the Host module, so a rebuild shows up as a new plugin version. */
  readonly hash: string
}

const exportPath = (exports: typeof Exports.Type | undefined, key: string): string | undefined => {
  const value = exports?.[key]
  if (typeof value === 'string') return value
  const target = value?.default ?? value?.import
  return typeof target === 'string' ? target : undefined
}

/**
 * SHA-256 of `bytes` as lowercase hex through the `Digest` service, the one hashing contract every runtime has. The layer
 * is built here for now: the plugin's setup (`plugin.ts`) does not carry `Digest` yet, and Q1 moves it into the runtime so
 * one build serves every plugin.
 */
const sha256Hex = (bytes: Uint8Array) =>
  Effect.flatMap(Digest.Digest, digest => digest.digestHex(Digest.sha256, bytes)).pipe(Effect.provide(Digest.layerWebCrypto))

const failed = (message: string, hint: string) => new DshCompatError({ message, hint })

/** Reads a DSH plugin package directory: package.json, the Host module, Cordis, the client and Typert entries, its patch. */
const read = Effect.fn('dsh package read')(function* (directory: string) {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const root = yield* fs
    .realPath(path.resolve(directory))
    .pipe(Effect.mapError(() => failed(`${directory} does not exist`, 'Pass a DSH plugin package directory, e.g. ~/dev/dshfiles/plugins/@dshfiles/policies.')))
  const manifestText = yield* fs
    .readFileString(path.join(root, 'package.json'))
    .pipe(Effect.mapError(() => failed(`${root} has no package.json`, 'Pass the package directory itself (the one holding package.json and dist/).')))
  const manifest = yield* Schema.decodeUnknownEffect(Schema.fromJsonString(PackageJson))(manifestText).pipe(
    Effect.mapError(error => failed(`${root}/package.json is not a package manifest: ${error.message}`, 'Check that the directory is an npm package.')),
  )
  const existing = (relative: string | undefined) =>
    relative === undefined
      ? Effect.succeed(Option.none<string>())
      : Effect.map(fs.exists(path.join(root, relative)).pipe(Effect.orElseSucceed(() => false)), exists =>
          exists ? Option.some(path.join(root, relative)) : Option.none(),
        )
  const module = yield* existing(exportPath(manifest.exports, '.') ?? manifest.main)
  const client = yield* existing(exportPath(manifest.exports, './client'))
  const typert = yield* existing(exportPath(manifest.exports, './remote'))
  const cordisPackage = yield* fs.realPath(path.join(root, 'node_modules', '@deepseek-ai', 'cordis')).pipe(Effect.option)
  const cordis = yield* Option.match(cordisPackage, {
    onNone: () => Effect.succeed(Option.none<string>()),
    onSome: directory =>
      fs.readFileString(path.join(directory, 'package.json')).pipe(
        Effect.flatMap(Schema.decodeUnknownEffect(Schema.fromJsonString(PackageJson))),
        Effect.map(cordisManifest => Option.some(path.join(directory, exportPath(cordisManifest.exports, '.') ?? cordisManifest.main ?? 'lib/index.js'))),
        Effect.orElseSucceed(() => Option.none<string>()),
      ),
  })
  const patch = yield* DshProfile.packagePatch({ root, packageName: manifest.name })
  const bytes = yield* Option.match(module, {
    onNone: () => Effect.succeed(new Uint8Array()),
    onSome: file => fs.readFile(file).pipe(Effect.orElseSucceed(() => new Uint8Array())),
  })
  const hash = yield* sha256Hex(Uint8Array.from(bytes))

  return {
    root,
    name: manifest.name,
    version: manifest.version ?? '0.0.0',
    module,
    cordis,
    client,
    typert,
    entry: patch.entry,
    disables: patch.disables,
    hash,
  } satisfies DshPackage
})

/** Why a package cannot run at all, before any process starts; none when it can. */
const unrunnable = (pkg: DshPackage): Option.Option<string> => {
  if (Option.isNone(pkg.module)) return Option.some('it has no built Host module (dist/index.js): build it in its workspace (dshx build), then import again')
  if (Option.isNone(pkg.cordis))
    return Option.some(
      'its node_modules holds no @deepseek-ai/cordis: it is a library other DSH plugins import (jj-cli, git-cli, credential-port), or its workspace is not installed (pnpm install)',
    )
  return Option.none()
}

/** The runner spec for a readable package. */
const specOf = (options: {
  readonly pkg: DshPackage
  readonly module: string
  readonly cordis: string
  readonly entry: string | null
  readonly config: { readonly [key: string]: Schema.Json }
  readonly guardOperations: ReadonlyArray<string>
  readonly forwardEvents: boolean
}): RunnerSpec => ({
  plugin: { id: DshNaming.pluginIdOf(options.pkg.name), version: `${options.pkg.version}+${options.pkg.hash.slice(0, 12)}` },
  package: { name: options.pkg.name, version: options.pkg.version, root: options.pkg.root },
  module: options.module,
  cordis: options.cordis,
  entry: options.entry,
  config: options.config,
  guardOperations: options.guardOperations,
  forwardEvents: options.forwardEvents,
  typert: Option.getOrNull(options.pkg.typert),
})

export const DshPackages = { read, unrunnable, specOf }
