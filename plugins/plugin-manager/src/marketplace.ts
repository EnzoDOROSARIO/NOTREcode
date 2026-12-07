import { Effect, FileSystem, Path, Schema, Struct } from 'effect'
import { type MarketEntry, MarketFeature, MarketScreenshot, type PluginOperationFailed, type PluginSummary } from './contracts.ts'
import { matchesMarketQuery } from './market-match.ts'
import type { IndexedRelease } from './plugin-index.ts'
import { Store } from './store.ts'

/** One line of `marketplace.gen.json` (`docs/src/marketplace-data.ts` writes it at `node --run regen`). */
const MarketLine = Schema.Struct({
  id: Schema.String,
  pitch: Schema.NullOr(Schema.String),
  useCases: Schema.Array(Schema.String),
  features: Schema.Array(MarketFeature),
  screenshots: Schema.Array(MarketScreenshot),
  /** Its catalog page says `recommended: yes`: the first run offers it (marketplace-plan D11). */
  recommended: Schema.Boolean,
})
type MarketLine = typeof MarketLine.Type

const MarketLines = Schema.Array(MarketLine)

const rebuildHint = 'Rebuild maocode: `node --run regen` writes plugins/plugin-manager/src/marketplace.gen.json from every features.json and catalog page.'

/**
 * The data the build carries, read once and decoded at the boundary. The JSON is imported lazily, so a command that never
 * opens the marketplace never loads its 360 KB.
 */
const data = Effect.tryPromise({
  try: () => import('./marketplace.gen.json', { with: { type: 'json' } }),
  catch: cause => Store.failed(`this build carries no marketplace data (${cause instanceof Error ? cause.message : String(cause)})`, rebuildHint),
}).pipe(
  Effect.flatMap(module =>
    Schema.decodeUnknownEffect(MarketLines)(module.default).pipe(
      Effect.mapError(() => Store.failed('the marketplace data this build carries is not the shape it reads', rebuildHint)),
    ),
  ),
  Effect.map(lines => new Map(lines.map(line => [line.id, line] as const))),
  Effect.withSpan('marketplace data read'),
)

/** The fields of a plugin's row the marketplace shows, enumerated: nothing else of the summary leaves the server. */
const summaryFields = ['id', 'name', 'description', 'kind', 'status', 'version', 'source', 'area', 'tags', 'icon', 'core', 'onboarding'] as const

const screenshotsOf = (indexed: IndexedRelease | undefined) =>
  (indexed?.release.screenshots ?? []).map(pair => ({ desktop: pair.desktop, phone: pair.phone ?? null }))

/**
 * A plugin this installation has: the build's catalog line first, then what the index says of the same id. A built-in
 * or a plugin file ships with the installation, so it has no signature verdict; an installed one takes the index's, and
 * one the index does not list is unsigned.
 */
const entryOf = (plugin: PluginSummary, line: MarketLine | undefined, indexed: IndexedRelease | undefined): MarketEntry => {
  const features = line?.features ?? []
  const screenshots = line?.screenshots ?? []
  return {
    ...Struct.pick(plugin, summaryFields),
    pitch: line?.pitch ?? indexed?.release.pitch ?? null,
    useCases: line !== undefined && line.useCases.length > 0 ? line.useCases : (indexed?.release.useCases ?? []),
    features: features.length > 0 ? features : (indexed?.release.features ?? []),
    screenshots: screenshots.length > 0 ? screenshots : screenshotsOf(indexed),
    install: null,
    signature: plugin.kind === 'installed' ? (indexed?.signature ?? 'unsigned') : null,
    signer: plugin.kind === 'installed' ? (indexed?.signer ?? null) : null,
    recommended: line?.recommended === true || indexed?.release.recommended === true,
  }
}

/** A plugin only the index knows: available to install from the source it names. */
const indexEntryOf = (indexed: IndexedRelease): MarketEntry => ({
  id: indexed.release.id,
  name: indexed.release.name,
  description: indexed.release.description,
  kind: 'index',
  status: 'available',
  version: indexed.release.version,
  source: indexed.release.source,
  area: indexed.area,
  tags: indexed.tags,
  icon: indexed.release.icon ?? null,
  core: false,
  onboarding: 0,
  pitch: indexed.release.pitch ?? null,
  useCases: indexed.release.useCases ?? [],
  features: indexed.release.features ?? [],
  screenshots: screenshotsOf(indexed),
  install: indexed.release.source,
  signature: indexed.signature,
  signer: indexed.signer,
  recommended: indexed.release.recommended === true,
})

/**
 * Every plugin the installation lists, joined with what the build's catalog and the public catalog say about it, by id;
 * then every release of the index the installation does not have.
 */
const catalog = (options: {
  readonly plugins: ReadonlyArray<PluginSummary>
  readonly lines: ReadonlyMap<string, MarketLine>
  readonly releases: ReadonlyArray<IndexedRelease>
  readonly query: string
}) => {
  const indexed = new Map(options.releases.map(each => [each.release.id, each] as const))
  const known = new Set(options.plugins.map(plugin => plugin.id))
  return [
    ...options.plugins.map(plugin => entryOf(plugin, options.lines.get(plugin.id), indexed.get(plugin.id))),
    ...[...indexed.values()].filter(each => !known.has(each.release.id)).map(indexEntryOf),
  ]
    .filter(entry => matchesMarketQuery(entry, options.query))
    .sort((left, right) => left.name.localeCompare(right.name, undefined, { sensitivity: 'base' }))
}

const notInBuildHint = 'Built-in screenshots ship with a source checkout; the docs catalog page shows them for a release.'

/**
 * The checkout the running code sits in, found by its workspace manifest above the module: a source run starts in
 * `plugins/plugin-manager/src`, the bundle `mao-update` builds in `apps/cli/dist/chunks`, so no fixed depth fits both.
 * Built-in screenshots are repository files (`apps/web/artifacts/…`).
 */
const checkoutRoot = Effect.fn('marketplace checkout root')(function* (from: URL) {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const climb = (directory: string): Effect.Effect<string, PluginOperationFailed> =>
    fs.exists(path.join(directory, 'pnpm-workspace.yaml')).pipe(
      Effect.orElseSucceed(() => false),
      Effect.flatMap(found => {
        if (found) return Effect.succeed(directory)
        const parent = path.dirname(directory)
        return parent === directory ? Effect.fail(Store.failed('this build sits outside a maocode checkout', notInBuildHint)) : climb(parent)
      }),
    )
  return yield* climb(path.dirname(yield* path.fromFileUrl(from)))
})

/**
 * Where a built-in's screenshot is on disk: only a file its catalog line names, and only inside the checkout, links
 * followed. A release binary carries the catalog text but not the images, and says so.
 */
const builtinScreenshot = Effect.fn('marketplace screenshot locate')(function* (input: {
  readonly id: string
  readonly file: string
  /** The module the lookup starts from: this file in a source run, its chunk in a bundle. */
  readonly from?: URL
}) {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const line = (yield* data).get(input.id)
  const named = line?.screenshots.some(pair => pair.desktop === input.file || pair.phone === input.file) === true
  if (!named)
    return yield* Store.failed(
      `${input.file} is not a screenshot the catalog names for ${input.id}`,
      `Ask for one of the files \`mao plugins catalog --query ${input.id}\` lists under screenshots.`,
    )
  const root = yield* checkoutRoot(input.from ?? new URL(import.meta.url)).pipe(Effect.flatMap(directory => fs.realPath(directory)))
  const real = yield* fs.realPath(path.join(root, input.file)).pipe(Effect.mapError(() => Store.failed(`${input.file} is not in this build`, notInBuildHint)))
  if (!real.startsWith(`${root}${path.sep}`))
    return yield* Store.failed(`${input.file} leads outside the checkout`, 'Name a screenshot file inside the repository in the catalog page or features.json.')
  return real
})

export class Marketplace {
  static readonly data = data
  static readonly catalog = catalog
  static readonly builtinScreenshot = builtinScreenshot
}
