import * as NodeRuntime from '@effect/platform-node/NodeRuntime'
import * as NodeServices from '@effect/platform-node/NodeServices'
import { Console, Effect, FileSystem, Path, Schema, Stdio } from 'effect'
import { Catalog } from './catalog.ts'
import { PagePieces } from './catalog-projection.ts'

/**
 * The marketplace data a `notre` build carries (plans/work/marketplace-plan.md D1): for every plugin with a catalog page
 * or a `features.json`, its pitch, use cases, feature lines and screenshot pairs, read the way the docs catalog reads
 * them. `plugins.catalog` joins it with the live registry, so Discover never waits on `node --run docs:build`. One
 * entry per line, sorted by id: a plugin whose page changed is a one-line diff.
 */
const marketplaceFile = 'plugins/plugin-manager/src/marketplace.gen.json'

class MarketplaceStale extends Schema.TaggedError<MarketplaceStale>()('MarketplaceStale', { message: Schema.String, hint: Schema.String }) {}

const FeaturesFile = Schema.Struct({
  features: Schema.Array(
    Schema.Struct({
      id: Schema.String,
      title: Schema.String,
      summary: Schema.String,
      surfaces: Schema.Array(Schema.String),
      proof: Schema.Array(Schema.Struct({ kind: Schema.String, desktop: Schema.optionalKey(Schema.String), phone: Schema.optionalKey(Schema.String) })),
    }),
  ),
})

const render = Effect.fn('marketplace data render')(function* (root: string) {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const pluginIds = (yield* fs.readDirectory(path.join(root, 'plugins'))).sort()
  const pageIds = (yield* fs.readDirectory(path.join(root, 'docs', 'catalog')))
    .filter(file => file.endsWith('.md') && file !== 'README.md')
    .map(file => file.slice(0, -3))
  const lines = yield* Effect.forEach(
    [...new Set([...pluginIds, ...pageIds])].sort(),
    id =>
      Effect.gen(function* () {
        const featuresPath = path.join(root, 'plugins', id, 'features.json')
        const features = (yield* fs.exists(featuresPath))
          ? (yield* Schema.decodeUnknownEffect(Schema.fromJsonString(FeaturesFile))(yield* fs.readFileString(featuresPath))).features
          : []
        const pagePath = path.join(root, 'docs', 'catalog', `${id}.md`)
        const parsed = (yield* fs.exists(pagePath)) ? Catalog.parseEntry({ id, text: yield* fs.readFileString(pagePath) }) : undefined

        const page = parsed === undefined || parsed instanceof Error ? undefined : parsed
        if (page === undefined && features.length === 0) return []
        const declared = features.flatMap(feature =>
          feature.proof.flatMap(proof =>
            proof.kind === 'screenshot' && proof.desktop !== undefined ? [proof.desktop, ...(proof.phone === undefined ? [] : [proof.phone])] : [],
          ),
        )
        const screenshots = PagePieces.mergeScreenshots([
          { files: page?.screenshots ?? [], namedBy: 'catalog-page' },
          { files: declared, namedBy: 'features-json' },
        ]).map(pair => ({ desktop: pair.desktop, phone: pair.phone }))
        const entry = {
          id,
          pitch: page === undefined ? null : PagePieces.pitchOf(page.body),
          useCases: page === undefined ? [] : PagePieces.useCasesOf(page.body),
          features: features.map(feature => ({ id: feature.id, title: feature.title, summary: feature.summary, surfaces: feature.surfaces })),
          screenshots,
          recommended: page?.recommended === true,
        }
        return [JSON.stringify(entry)]
      }),
    { concurrency: 8 },
  )

  return `[\n${lines.flat().join(',\n')}\n]\n`
})

const program = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const args = yield* (yield* Stdio.Stdio).args
  const root = args.find(arg => arg !== '--check') ?? path.resolve(import.meta.dirname, '../..')
  const file = path.join(root, marketplaceFile)
  const generated = yield* render(root)
  if (!args.includes('--check')) return yield* fs.writeFileString(file, generated)
  const current = (yield* fs.exists(file)) ? yield* fs.readFileString(file) : ''
  if (current !== generated)
    return yield* new MarketplaceStale({
      message: `${marketplaceFile} is stale.`,
      hint: 'Run node --run regen -- --only marketplace, then commit the file it rewrites.',
    })
}).pipe(Effect.catchTag('MarketplaceStale', error => Console.error(`${error.message}\n${error.hint}`).pipe(Effect.andThen(Effect.fail(error)))))

if (import.meta.main) program.pipe(Effect.provide(NodeServices.layer), NodeRuntime.runMain)
