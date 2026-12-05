import { Effect, FileSystem, Path, Schema, Struct } from 'effect'
import { type MarketEntry, MarketFeature, MarketScreenshot, type PluginSummary } from './contracts.ts'
import { matchesMarketQuery } from './market-match.ts'
import { Store } from './store.ts'

/** One line of `marketplace.gen.json` (`docs/src/marketplace-data.ts` writes it at `node --run regen`). */
const MarketLine = Schema.Struct({
  id: Schema.String,
  pitch: Schema.NullOr(Schema.String),
  useCases: Schema.Array(Schema.String),
  features: Schema.Array(MarketFeature),
  screenshots: Schema.Array(MarketScreenshot),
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

const entryOf = (plugin: PluginSummary, line: MarketLine | undefined): MarketEntry => ({
  ...Struct.pick(plugin, summaryFields),
  pitch: line?.pitch ?? null,
  useCases: line?.useCases ?? [],
  features: line?.features ?? [],
  screenshots: line?.screenshots ?? [],
})

/** Every plugin the installation lists, joined with what the build's catalog says about it, by name. */
const catalog = (options: { readonly plugins: ReadonlyArray<PluginSummary>; readonly lines: ReadonlyMap<string, MarketLine>; readonly query: string }) =>
  options.plugins
    .map(plugin => entryOf(plugin, options.lines.get(plugin.id)))
    .filter(entry => matchesMarketQuery(entry, options.query))
    .sort((left, right) => left.name.localeCompare(right.name, undefined, { sensitivity: 'base' }))

/** The checkout a source run sits in: built-in screenshots are repository files (`apps/web/artifacts/…`). */
const checkoutRoot = Effect.fn('marketplace checkout root')(function* () {
  const path = yield* Path.Path
  return yield* path.fromFileUrl(new URL('../../../', import.meta.url))
})

/**
 * Where a built-in's screenshot is on disk: only a file its catalog line names, and only inside the checkout, links
 * followed. A release binary carries the catalog text but not the images, and says so.
 */
const builtinScreenshot = Effect.fn('marketplace screenshot locate')(function* (input: { readonly id: string; readonly file: string }) {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const line = (yield* data).get(input.id)
  const named = line?.screenshots.some(pair => pair.desktop === input.file || pair.phone === input.file) === true
  if (!named)
    return yield* Store.failed(
      `${input.file} is not a screenshot the catalog names for ${input.id}`,
      `Ask for one of the files \`mao plugins catalog --query ${input.id}\` lists under screenshots.`,
    )
  const root = yield* checkoutRoot().pipe(Effect.flatMap(directory => fs.realPath(directory)))
  const real = yield* fs
    .realPath(path.join(root, input.file))
    .pipe(
      Effect.mapError(() =>
        Store.failed(`${input.file} is not in this build`, 'Built-in screenshots ship with a source checkout; the docs catalog page shows them for a release.'),
      ),
    )
  if (!real.startsWith(`${root}${path.sep}`))
    return yield* Store.failed(`${input.file} leads outside the checkout`, 'Name a screenshot file inside the repository in the catalog page or features.json.')
  return real
})

export class Marketplace {
  static readonly data = data
  static readonly catalog = catalog
  static readonly builtinScreenshot = builtinScreenshot
}
