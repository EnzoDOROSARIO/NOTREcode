import { Effect, FileSystem, Path, Schema } from 'effect'

/**
 * The hashed files earlier `notre serve --hot` builds left under `assets/`. A watch build never empties its directory, so
 * a page still drawing an earlier build loads that build's lazy chunks until it swaps; without an end to it the directory
 * only grew (733 to 2791 files over one breaker round). A file goes once none of the last `keptBuilds` builds held it. A
 * page older than that asks for a chunk that is gone and does what it does after a restart on a new build: it swaps onto
 * the served one, or offers Reload (`web/build-skew.ts`).
 *
 * The record (`.asset-builds.json`, beside the build) outlives the server: a core save starts a new server and a new watch
 * child, and a count that started over with each would never reach its end.
 */
export const keptBuilds = 20

export const assetBuildsFile = '.asset-builds.json'

/** The number of the last build, and for each file under `assets/` the last build that held it. */
const AssetBuilds = Schema.Struct({ build: Schema.Int, heldBy: Schema.Record(Schema.String, Schema.Int) })
const AssetBuildsText = Schema.fromJsonString(AssetBuilds)

/**
 * Reads the record of `outDir` and answers what to run after each build is written, with the names it wrote. A file the
 * record does not name (a one-shot build's, or one from before the record) counts as held by the build before the first.
 * Only names the record holds are ever deleted, and nothing here fails a build: a file that stays is only a file more.
 */
const track = Effect.fn('web old assets track')(function* (options: { readonly outDir: string; readonly keep?: number }) {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const keep = options.keep ?? keptBuilds
  const record = path.join(options.outDir, assetBuildsFile)
  const recorded = yield* fs.readFileString(record).pipe(
    Effect.flatMap(Schema.decodeUnknownEffect(AssetBuildsText)),
    Effect.orElseSucceed((): typeof AssetBuilds.Type => ({ build: 0, heldBy: {} })),
  )
  const present = yield* fs.readDirectory(path.join(options.outDir, 'assets')).pipe(Effect.orElseSucceed((): ReadonlyArray<string> => []))
  const before = new Map(Object.entries(recorded.heldBy))
  const heldBy = new Map(present.map(name => [name, before.get(name) ?? recorded.build] as const))
  let build = recorded.build

  return Effect.fn('web old assets prune')(function* (written: ReadonlyArray<string>) {
    build += 1
    for (const file of written) if (path.dirname(file) === 'assets') heldBy.set(path.basename(file), build)
    const old = [...heldBy].flatMap(([name, last]) => (last <= build - keep ? [name] : []))
    yield* Effect.forEach(
      old,
      name =>
        fs.remove(path.join(options.outDir, 'assets', name), { force: true }).pipe(
          Effect.andThen(Effect.sync(() => heldBy.delete(name))),
          // It stays in the record, so the next build tries again.
          Effect.ignore,
        ),
      { concurrency: 8, discard: true },
    )
    yield* Effect.flatMap(Schema.encodeEffect(AssetBuildsText)({ build, heldBy: Object.fromEntries(heldBy) }), text => fs.writeFileString(record, text)).pipe(
      Effect.ignore,
    )
  })
})

export const OldAssets = { track }
