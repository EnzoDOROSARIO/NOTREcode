import { Effect, FileSystem, Path, Schema } from 'effect'

/**
 * `packages/runtime/distribution.json`: the build's own answer to what it contains.
 *
 * A generator that assembles tables for a build reads this instead of walking `plugins/`, so a build that leaves a
 * plugin out has no row for it — rather than a row whose module the build cannot import.
 */

/** Where the distribution lives. */
const distributionFile = 'packages/runtime/distribution.json'

/** The surfaces a distribution points at, each one profile document (`packages/runtime/profiles/<name>.json`). */
export const surfaceNames = ['default', 'core', 'bootstrap', 'offline'] as const
type SurfaceName = (typeof surfaceNames)[number]

/**
 * A distribution is an envelope, not a format of its own: the plugin packages the build ships, and where each surface's
 * profile document lives, relative to `packages/runtime`. `default` is the profile every boot starts from.
 */
const DistributionFile = Schema.Struct({
  format: Schema.Literal('notrecode.distribution'),
  version: Schema.Literal(1),
  packages: Schema.Array(Schema.String),
  profiles: Schema.Struct({
    default: Schema.String,
    /** The plugin packages the `notre` core still names itself, rather than through a generated table. */
    core: Schema.optionalKey(Schema.String),
    /** S1 of plans/work/cli-core-split.md: the plugin packages that boot, explain themselves and install the rest. */
    bootstrap: Schema.optionalKey(Schema.String),
    /** S15: what the release binary carries beyond the bootstrap, so a first turn works offline with no pack. */
    offline: Schema.optionalKey(Schema.String),
  }),
})

/**
 * What this reader needs of a surface's profile document: the envelope and the packages it names. The whole document is
 * a `notrecode.profile` the profile loader reads (`UserProfileFile`, checked in `test/boundary.test.ts`).
 */
const SurfaceProfile = Schema.Struct({
  format: Schema.Literal('notrecode.profile'),
  version: Schema.Literal(1),
  name: Schema.String,
  packages: Schema.optionalKey(Schema.Array(Schema.String)),
})

class InvalidDistribution extends Schema.TaggedError<InvalidDistribution>()('InvalidDistribution', { message: Schema.String }) {}

/** What a generator needs from a distribution: the plugin packages it may name. */
export interface Distribution {
  /** The plugin packages this build ships, by `package.json` name: the set every generated table is scoped to. */
  readonly packages: ReadonlySet<string>
  /** The default profile every boot starts from, kept as the document a person writes. */
  readonly profile: Schema.Json
  /** The plugin packages the `notre` core names by hand; empty for a distribution that names none. */
  readonly core: ReadonlyArray<string>
  /** The bootstrap plugin packages (S1); empty for a distribution that names none. */
  readonly bootstrap: ReadonlyArray<string>
  /** The offline set the binary carries beyond the bootstrap (S15). */
  readonly offline: ReadonlyArray<string>
}

/** Read `root`'s distribution (`packages/runtime/distribution.json`) and the profile document of each surface it points at. */
export const readDistribution = Effect.fn('distribution read')(function* (options: {
  readonly root: string
}): Effect.fn.Return<Distribution, InvalidDistribution, FileSystem.FileSystem | Path.Path> {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const text = yield* fs.readFileString(path.join(options.root, distributionFile)).pipe(
    Effect.mapError(
      () =>
        new InvalidDistribution({
          message: `No distribution at ${distributionFile}: a build is generated from the plugin packages it ships. Restore it from main (jj restore --from main@origin packages/runtime/distribution.json).`,
        }),
    ),
  )
  const document = yield* Schema.decodeUnknownEffect(Schema.fromJsonString(DistributionFile))(text).pipe(
    Effect.mapError(
      () =>
        new InvalidDistribution({
          message: `${distributionFile} is not a distribution: it names the plugin packages this build ships under \`packages\` and each surface's profile document under \`profiles\`.`,
        }),
    ),
  )
  const surface = Effect.fn('distribution surface read')(function* (name: SurfaceName, file: string) {
    const relative = path.join(path.dirname(distributionFile), file)
    return yield* fs.readFileString(path.join(options.root, relative)).pipe(
      Effect.flatMap(Schema.decodeUnknownEffect(Schema.fromJsonString(Schema.Json))),
      Effect.flatMap(json => Effect.map(Schema.decodeUnknownEffect(SurfaceProfile)(json), document => ({ json, document }))),
      Effect.mapError(
        () =>
          new InvalidDistribution({
            message: `${distributionFile} points its ${name} surface at ${relative}, which is not a profile document (\`notrecode.profile\`).`,
          }),
      ),
    )
  })
  const packagesOf = Effect.fn('distribution surface packages')(function* (name: Exclude<SurfaceName, 'default'>) {
    const file = document.profiles[name]
    if (file === undefined) return []
    return (yield* surface(name, file)).document.packages ?? []
  })

  return {
    packages: new Set(document.packages),
    profile: (yield* surface('default', document.profiles.default)).json,
    core: yield* packagesOf('core'),
    bootstrap: yield* packagesOf('bootstrap'),
    offline: yield* packagesOf('offline'),
  }
})
