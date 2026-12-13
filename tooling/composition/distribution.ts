import { Effect, FileSystem, Path, Schema } from 'effect'

/**
 * `packages/runtime/distribution.json`: the build's own answer to what it contains.
 *
 * A generator that assembles tables for a build reads this instead of walking `plugins/`, so a build that leaves a
 * plugin out has no row for it — rather than a row whose module the build cannot import.
 */

/** Where a distribution lives unless a flag names another file. */
export const distributionFile = 'packages/runtime/distribution.json'

/**
 * A distribution is an envelope, not a format of its own: the plugin packages the build ships, and the default profile
 * (`notrecode.profile`) every boot starts from.
 */
const DistributionFile = Schema.Struct({
  format: Schema.Literal('notrecode.distribution'),
  version: Schema.Literal(1),
  packages: Schema.Array(Schema.String),
  /** S1 of plans/work/cli-core-split.md: the plugin packages that boot, explain themselves and install the rest. */
  bootstrap: Schema.optionalKey(Schema.Array(Schema.String)),
  /** S15: what the release binary carries beyond the bootstrap, so a first turn works offline with no pack. */
  offline: Schema.optionalKey(Schema.Array(Schema.String)),
  profile: Schema.Json,
})

class InvalidDistribution extends Schema.TaggedError<InvalidDistribution>()('InvalidDistribution', { message: Schema.String }) {}

/** What a generator needs from a distribution: the plugin packages it may name. */
export interface Distribution {
  /** The plugin packages this build ships, by `package.json` name: the set every generated table is scoped to. */
  readonly packages: ReadonlySet<string>
  /** The default profile every boot starts from, kept as the document a person writes. */
  readonly profile: Schema.Json
  /** The bootstrap plugin packages (S1); empty for a distribution that names none. */
  readonly bootstrap: ReadonlyArray<string>
  /** The offline set the binary carries beyond the bootstrap (S15). */
  readonly offline: ReadonlyArray<string>
}

/**
 * Read `root`'s distribution. `file` names another one, relative to `root`: that is how a build with a different plugin
 * set is generated from the same tree.
 */
export const readDistribution = (options: {
  readonly root: string
  readonly file?: string | undefined
}): Effect.Effect<Distribution, InvalidDistribution, FileSystem.FileSystem | Path.Path> =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const relative = options.file ?? distributionFile
    const text = yield* fs.readFileString(path.join(options.root, relative)).pipe(
      Effect.mapError(
        () =>
          new InvalidDistribution({
            message: `No distribution at ${relative}: a build is generated from the plugin packages it ships. Write that file, or pass --distribution <file>.`,
          }),
      ),
    )
    const document = yield* Schema.decodeUnknownEffect(Schema.fromJsonString(DistributionFile))(text).pipe(
      Effect.mapError(
        () =>
          new InvalidDistribution({
            message: `${relative} is not a distribution: it names the plugin packages this build ships under \`packages\` and the default profile under \`profile\`.`,
          }),
      ),
    )

    return { packages: new Set(document.packages), profile: document.profile, bootstrap: document.bootstrap ?? [], offline: document.offline ?? [] }
  })
