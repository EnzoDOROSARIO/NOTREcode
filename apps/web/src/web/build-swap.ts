import { Schema } from 'effect'
import { pageRegistry } from './shell/page-registry.ts'
import { type IslandTable, type PluginTable, type Tables, ViewTables } from './view-tables.ts'

/**
 * The swap itself (`build-skew.ts`), a chunk of its own: the page loads it only when its connection came back or a
 * chunk failed, never at boot. It reads the served manifest (`../view-manifest.ts`), swaps the stylesheet and the drawn
 * views that changed when the shell is the page's own, or answers `update` for the prompt.
 */

const ViewManifest = Schema.Struct({
  build: Schema.String,
  shell: Schema.String,
  stylesheet: Schema.NullOr(Schema.String),
  views: Schema.Record(Schema.String, Schema.String),
})
type ViewManifest = typeof ViewManifest.Type

const decodeManifest = Schema.decodeUnknownOption(Schema.fromJsonString(ViewManifest))

const decoded = (text: string | undefined): ViewManifest | undefined => {
  const manifest = text === undefined ? undefined : decodeManifest(text)
  return manifest?._tag === 'Some' ? manifest.value : undefined
}

/** A served build's table: the fixed name, with the build's id in the query so the browser fetches it anew. */
const servedUrl = (options: { readonly file: string; readonly build: string }) => `/views/${options.file}?build=${encodeURIComponent(options.build)}`

/** The same source built again, so the same shape; checked by the export the page calls, never assumed. */
const servedIslands = (build: string): Promise<IslandTable> =>
  import(/* @vite-ignore */ servedUrl({ file: 'island-loaders.js', build })).then((module: Partial<IslandTable>) => {
    const loadIsland = module.loadIsland
    if (typeof loadIsland !== 'function') throw new Error('the served island table has no loadIsland')
    return { loadIsland }
  })

const servedPlugins = (build: string): Promise<PluginTable> =>
  import(/* @vite-ignore */ servedUrl({ file: 'plugin-islands.js', build })).then((module: { readonly pluginIslands?: PluginTable }) => {
    if (module.pluginIslands === undefined) throw new Error('the served plugin table has no pluginIslands')
    return module.pluginIslands
  })

/** The tables of the build `build` serves, fetched once so a swap and the loads after it share them. */
const servedTables = (build: string): Tables => {
  const islands = servedIslands(build)
  const plugins = servedPlugins(build)
  return { islands: () => islands, plugins: () => plugins }
}

/** The new stylesheet linked and loaded before the old one goes, so no frame draws a view without its rules. */
const swapStylesheet = (from: string | null, to: string | null): Promise<void> => {
  if (to === null || from === to) return Promise.resolve()
  const old = from === null ? null : document.querySelector(`link[rel="stylesheet"][href="/${from}"]`)
  const next = document.createElement('link')
  next.rel = 'stylesheet'
  next.href = `/${to}`
  return new Promise<void>((resolve, reject) => {
    next.addEventListener('load', () => resolve())
    next.addEventListener('error', () => reject(new Error(`the stylesheet ${to} did not load`)))
    document.head.append(next)
  }).then(() => old?.remove())
}

/** Loads one changed view from the new build's table, so its drawn body is replaced only by one that loaded. */
const preload = (tables: Tables, key: string): Promise<void> => {
  const [kind, ...rest] = key.split(':')
  const name = rest.join(':')
  if (kind === 'island') return tables.islands().then(table => table.loadIsland(name).then(() => undefined))
  return tables.plugins().then(table => {
    const load = Object.hasOwn(table, name) ? table[name] : undefined
    if (load === undefined) throw new Error(`the new build has no island ${name}`)
    return load().then(() => undefined)
  })
}

export type Outcome = 'current' | 'swapped' | 'update'

/** The build this page runs since its last swap; `undefined` until it swapped once (its own build is the boot read). */
let swappedTo: ViewManifest | undefined

/**
 * One look at the served build. `own` is the page's build's manifest as the server answered it at boot (`undefined`
 * when it already served another build then: the page cannot tell which views it has, so a newer build asks for the
 * reload); `served` is what it answers now.
 */
export const look = (options: {
  readonly ownBuild: string | undefined
  readonly own: string | undefined
  readonly served: string | undefined
}): Promise<Outcome> => {
  const served = decoded(options.served)
  const booted = decoded(options.own)
  const own = swappedTo ?? (booted?.build === options.ownBuild ? booted : undefined)
  if (served === undefined) return Promise.resolve('current')
  if (own === undefined) return Promise.resolve(served.build === options.ownBuild ? 'current' : 'update')
  if (served.build === own.build) return Promise.resolve('current')
  if (own.shell !== served.shell) return Promise.resolve('update')
  const tables = servedTables(served.build)
  const drawn = Object.keys(served.views).filter(key => own.views[key] !== served.views[key] && ViewTables.drawnBy(key).length > 0)
  return Promise.all([tables.islands(), tables.plugins(), swapStylesheet(own.stylesheet, served.stylesheet), ...drawn.map(key => preload(tables, key))]).then(
    () => {
      ViewTables.adopt(tables)
      swappedTo = served
      for (const key of drawn) for (const layoutKey of ViewTables.drawnBy(key)) pageRegistry.reload(layoutKey)
      return 'swapped' as const
    },
    // The page keeps the views it draws, from its own build, and asks for the reload that brings the new one.
    () => 'update' as const,
  )
}
