import { Effect, FileSystem, Path, PlatformError, Schema } from 'effect'

/**
 * What a plugin needs from the machine it is enabled on, declared in its manifest under `maocode.requires`:
 *
 * ```json
 * { "maocode": { "requires": { "binaries": [{ "name": "ffmpeg", "version": ">=6", "why": "it encodes the clip" }],
 *                              "packages": [{ "name": "sharp", "why": "it resizes the thumbnails" }] } } }
 * ```
 *
 * Nothing is ever downloaded on the fly: a requirement is checked, and an unmet one refuses the enable with the install
 * step in the hint (plans/work/plugin-requires.md). The `why` is mandatory because it is the only thing that tells a
 * user whether they want that install at all; `version` is optional and is shown in the install step rather than
 * interpreted here, so this module stays free of a version-range parser (the manager owns the one range check it needs).
 */

/** One program the plugin needs on the `PATH` maocode starts with, or at an absolute path. */
export const RequiredBinary = Schema.Struct({
  /** A command name (`ffmpeg`) or an absolute path a packaged binary lives at. */
  name: Schema.NonEmptyString,
  /** What the plugin was written against; shown in the install step, not compared. */
  version: Schema.optionalKey(Schema.NonEmptyString),
  /** What breaks without it, in the user's words. */
  why: Schema.NonEmptyString,
})
export type RequiredBinary = typeof RequiredBinary.Type

/** One npm package the plugin imports, installed next to it. */
export const RequiredPackage = Schema.Struct({
  name: Schema.NonEmptyString,
  version: Schema.optionalKey(Schema.NonEmptyString),
  why: Schema.NonEmptyString,
})
export type RequiredPackage = typeof RequiredPackage.Type

/** `maocode.requires`: the machine requirements of one plugin. Omitted lists need nothing. */
export const PluginRequires = Schema.Struct({
  binaries: Schema.optionalKey(Schema.Array(RequiredBinary)),
  packages: Schema.optionalKey(Schema.Array(RequiredPackage)),
})
export type PluginRequires = typeof PluginRequires.Type

/** One unmet requirement, as `mao doctor` and `plugins list` list it: what was wanted, what was found, and the fix. */
export const UnmetRequirement = Schema.Struct({
  kind: Schema.Literals(['binary', 'package']),
  name: Schema.String,
  version: Schema.optionalKey(Schema.String),
  why: Schema.String,
  /** The step that meets it, in the user's words. */
  fix: Schema.String,
})
export type UnmetRequirement = typeof UnmetRequirement.Type

export interface RequiresOptions {
  /** The plugin id the refusal names. */
  readonly plugin: string
  readonly requires: PluginRequires
  /** The `PATH` maocode starts with, already split into directories, in lookup order. */
  readonly directories: ReadonlyArray<string>
  /** Directories whose `node_modules` may hold a required package: the plugin's own root, the installation's. */
  readonly packageRoots?: ReadonlyArray<string>
}

/** `name` or `name version`, for a message or a fix. */
const wanted = (requirement: { readonly name: string; readonly version?: string | undefined }) =>
  requirement.version === undefined ? requirement.name : `${requirement.name} ${requirement.version}`

/**
 * A missing, or unreadable, path is not a failure: a requirement is unmet, and that is an answer. Only the platform
 * error is recovered — a defect in the file system still surfaces instead of reading as "not installed".
 */
const unreadableIsAbsent = (read: Effect.Effect<boolean, PlatformError.PlatformError>) =>
  read.pipe(Effect.catchIf(PlatformError.isPlatformError, () => Effect.succeed(false)))

/**
 * The requirements of `options.requires` the machine does not meet, in declaration order: binaries first, then packages.
 * Reads the file system and nothing else — no spawn, no network, no install.
 */
export const unmetRequires = (options: RequiresOptions): Effect.Effect<ReadonlyArray<UnmetRequirement>, never, FileSystem.FileSystem | Path.Path> =>
  Effect.gen(function* () {
    const path = yield* Path.Path
    const fs = yield* FileSystem.FileSystem
    const existsOrFalse = (file: string) => unreadableIsAbsent(fs.exists(file))
    /** `stat` follows symlinks, so a link to a program counts as the program; a directory never does. */
    const isFileOrFalse = (file: string) => unreadableIsAbsent(Effect.map(fs.stat(file), info => info.type === 'File'))
    const onPath = (name: string) =>
      path.isAbsolute(name)
        ? isFileOrFalse(name)
        : Effect.forEach(options.directories, directory => isFileOrFalse(path.join(directory, name)), { concurrency: 4 }).pipe(
            Effect.map(found => found.some(Boolean)),
          )
    const providesPackage = (name: string) =>
      Effect.forEach(options.packageRoots ?? [], root => existsOrFalse(path.join(root, 'node_modules', name, 'package.json')), { concurrency: 4 }).pipe(
        Effect.map(found => found.some(Boolean)),
      )

    const binaries = yield* Effect.forEach(options.requires.binaries ?? [], binary => Effect.map(onPath(binary.name), present => ({ binary, present })), {
      concurrency: 4,
    })
    const packages = yield* Effect.forEach(
      options.requires.packages ?? [],
      aPackage => Effect.map(providesPackage(aPackage.name), present => ({ aPackage, present })),
      { concurrency: 4 },
    )
    const unmetBinaries = binaries
      .filter(binary => !binary.present)
      .map(({ binary }): UnmetRequirement => {
        const fix = `install ${wanted(binary)} and put it on the PATH maocode starts with; needed because ${binary.why}`
        return binary.version === undefined
          ? { kind: 'binary', name: binary.name, why: binary.why, fix }
          : { kind: 'binary', name: binary.name, version: binary.version, why: binary.why, fix }
      })
    const unmetPackages = packages
      .filter(aPackage => !aPackage.present)
      .map(({ aPackage }): UnmetRequirement => {
        const fix = `install it where the plugin resolves its imports: pnpm add ${wanted(aPackage)}; needed because ${aPackage.why}`
        return aPackage.version === undefined
          ? { kind: 'package', name: aPackage.name, why: aPackage.why, fix }
          : { kind: 'package', name: aPackage.name, version: aPackage.version, why: aPackage.why, fix }
      })
    return [...unmetBinaries, ...unmetPackages]
  })

/** What an enable refuses with: every unmet requirement, and the one step that meets each. */
export class PluginRequiresUnmet extends Schema.TaggedError<PluginRequiresUnmet>()('PluginRequiresUnmet', {
  plugin: Schema.String,
  missing: Schema.Array(UnmetRequirement),
  message: Schema.String,
  hint: Schema.String,
}) {}

/** The refusal for a plugin whose requirements are unmet, or success when they all hold. */
export const refuseUnmetRequires = (options: RequiresOptions): Effect.Effect<void, PluginRequiresUnmet, FileSystem.FileSystem | Path.Path> =>
  Effect.flatMap(unmetRequires(options), missing =>
    missing.length === 0
      ? Effect.void
      : Effect.fail(
          new PluginRequiresUnmet({
            plugin: options.plugin,
            missing: [...missing],
            message: `${options.plugin} needs ${missing.map(each => wanted(each)).join(', ')}`,
            hint: `${missing.map(each => each.fix).join('; ')}. Then enable ${options.plugin} again.`,
          }),
        ),
  )
