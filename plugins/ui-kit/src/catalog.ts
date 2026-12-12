import type { KitEntry } from '@notrecode/web-plugin/kit'
import { Effect } from 'effect'
import type { KitCatalog, KitComponent, KitTokenGroup } from './contracts.ts'
import { kitSources } from './kit-sources.gen.ts'
import { kitThemes, tokenGroups } from './tokens.ts'

/** One `./kit-entries` module as loaded: its entries, or why it could not be read. */
export interface LoadedSource {
  readonly source: string
  readonly entries: ReadonlyArray<KitEntry>
  readonly failure: string | undefined
}

type Loader = () => Promise<{ readonly kitEntries: ReadonlyArray<KitEntry> }>

/** Every kit source, each on its own: one that throws is reported and the others still list. */
const loadSources = (sources: Readonly<Record<string, Loader>> = kitSources): Effect.Effect<ReadonlyArray<LoadedSource>> =>
  Effect.forEach(
    Object.entries(sources),
    ([source, load]) =>
      Effect.tryPromise(load).pipe(
        Effect.map((module): LoadedSource => ({ source, entries: module.kitEntries, failure: undefined })),
        Effect.catch(error =>
          Effect.succeed<LoadedSource>({ source, entries: [], failure: error.cause instanceof Error ? error.cause.message : String(error.cause) }),
        ),
      ),
    { concurrency: 'unbounded' },
  ).pipe(Effect.withSpan('kit sources load', { attributes: { sources: Object.keys(sources).length } }))

const componentOf = (entry: KitEntry, declaredBy: string): KitComponent => ({
  id: entry.id,
  title: entry.title,
  group: entry.group,
  source: entry.source,
  declaredBy,
  covers: [...entry.covers],
  description: entry.description,
  keywords: [...(entry.keywords ?? [])],
  props: (entry.props ?? []).map(prop =>
    prop.default === undefined
      ? { name: prop.name, type: prop.type, description: prop.description }
      : { name: prop.name, type: prop.type, description: prop.description, default: prop.default },
  ),
  usage: entry.usage,
  examples: entry.examples.map(example => ({ id: example.id, label: example.label, states: [...example.states], code: example.code })),
})

const wordsOf = (query: string) =>
  query
    .toLowerCase()
    .split(/\s+/u)
    .filter(word => word !== '')

/** Every word typed is in the text: Raycast's and VS Code's filter, order-free. */
const holds = (text: string, words: ReadonlyArray<string>) => {
  const haystack = text.toLowerCase()
  return words.every(word => haystack.includes(word))
}

const componentText = (component: KitComponent) =>
  [
    component.id,
    component.title,
    component.group,
    component.source,
    component.description,
    ...component.keywords,
    ...component.examples.map(example => example.label),
  ].join(' ')

/** The components and tokens holding every word of `query`; a group whose tokens all miss is left out. */
const filterCatalog = (catalog: KitCatalog, query: string): KitCatalog => {
  const words = wordsOf(query)
  if (words.length === 0) return catalog
  const tokens: ReadonlyArray<KitTokenGroup> = catalog.tokens.flatMap(group => {
    const kept = group.tokens.filter(token => holds(`${group.title} ${group.id} ${token.name} ${token.variable} ${token.value}`, words))
    return kept.length === 0 ? [] : [{ ...group, tokens: kept }]
  })
  return { ...catalog, components: catalog.components.filter(component => holds(componentText(component), words)), tokens }
}

/** Components sorted by group then title, so the sidebar reads as shadcn's: sections, then names. */
const byGroupThenTitle = (a: KitComponent, b: KitComponent) => a.group.localeCompare(b.group) || a.title.localeCompare(b.title)

const catalogOf = (loaded: ReadonlyArray<LoadedSource>): KitCatalog => ({
  components: loaded.flatMap(source => source.entries.map(entry => componentOf(entry, source.source))).sort(byGroupThenTitle),
  tokens: tokenGroups(),
  themes: kitThemes,
  failures: loaded.flatMap(source => (source.failure === undefined ? [] : [{ source: source.source, message: source.failure }])),
})

const readCatalog = (input: { readonly query?: string | undefined }) =>
  loadSources().pipe(Effect.map(loaded => filterCatalog(catalogOf(loaded), input.query ?? '')))

/** Reading the kit: its sources, one entry as data, the whole catalog, and a search over it. */
export class KitCatalogs {
  static readonly load = loadSources
  static readonly componentOf = componentOf
  static readonly of = catalogOf
  static readonly filter = filterCatalog
  static readonly read = readCatalog
}
