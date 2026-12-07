/**
 * What a served build says about its code, so a page built from an older one can tell how far behind it is
 * (`web/build-skew.ts`): the shell (the entry and every chunk it reaches without going through a view table) and each
 * view a table loads (`effect-ui/island-loaders.ts` for the built-in islands, `plugin-islands.gen.ts` for the plugins').
 * Vite names every chunk by its content hash, and a chunk's name changes with the names of the chunks it imports, so a
 * set of file names is a content hash of the code behind it. The view tables keep a fixed name (`views/<name>.js`): a
 * view that changed renames its own chunk and rewrites its table, never the entry that imports the table, so the shell's
 * set stays the same and the page can swap that view without reloading. Content hashes only: two builds of one tree
 * write the same manifest.
 *
 * Vite's own HMR draws the same boundary (a module that accepts its update stops the walk to the root); Linear and Figma
 * ship a new client the same way, swapping what they can and asking for a reload when the core changed.
 */

/** The fields of a Rolldown output chunk the manifest reads. */
export interface ManifestChunk {
  readonly fileName: string
  readonly imports: ReadonlyArray<string>
  readonly dynamicImports: ReadonlyArray<string>
  readonly isEntry: boolean
}

/** One view table chunk and what it maps each key to: the chunk file its `import()` names. */
export interface ViewTable {
  /** `island` or `plugin`: the key prefix in the manifest. */
  readonly kind: 'island' | 'plugin'
  readonly fileName: string
  readonly views: ReadonlyArray<{ readonly key: string; readonly fileName: string }>
}

export interface ViewManifest {
  /** Changes when anything in this manifest changes: what the page's `maocode-build` meta names. */
  readonly build: string
  readonly shell: string
  /** The one atomic stylesheet; a view swap brings the new one in when it changed. */
  readonly stylesheet: string | null
  /** `island:<id>` / `plugin:<module>` → the content hash of what that view loads beyond the shell. */
  readonly views: Readonly<Record<string, string>>
}

/** Where the manifest is served, beside the tables, under a name that never changes. */
export const viewManifestPath = 'views/manifest.json'

/** The table chunks' fixed directory: everything else is content-addressed under `assets/`. */
export const viewTableDirectory = 'views'

/**
 * Every view a table chunk's code loads, by key: `health: () => import("../assets/health-component-Ab12Cd34.js")`, a
 * quoted key for a plugin module, and the import wrapped in Vite's preload helper (`__vitePreload(() => import(...))`,
 * renamed by the minifier). Paths are relative to the table chunk; the answer is each chunk's file name.
 */
export const tableViewsOf = (options: {
  readonly code: string
  readonly fileName: string
}): ReadonlyArray<{ readonly key: string; readonly fileName: string }> => {
  const directory = options.fileName.split('/').slice(0, -1)
  const entries =
    /(?:'([^']+)'|"([^"]+)"|([A-Za-z_$][\w$]*))\s*:\s*(?:async\s*)?\(\)\s*=>\s*(?:[A-Za-z_$][\w$]*\(\s*(?:async\s*)?\(\)\s*=>\s*)?import\(\s*["'`]([^"'`]+)["'`]\s*\)/gu
  return [...options.code.matchAll(entries)].map(match => {
    const key = match[1] ?? match[2] ?? match[3] ?? ''
    const parts = [...directory]
    for (const segment of (match[4] ?? '').split('/')) {
      if (segment === '.' || segment === '') continue
      if (segment === '..') parts.pop()
      else parts.push(segment)
    }
    return { key, fileName: parts.join('/') }
  })
}

/** Every chunk `from` reaches, statically or lazily, without entering a chunk in `stop`. */
const reach = (options: { readonly from: string; readonly chunks: ReadonlyMap<string, ManifestChunk>; readonly stop: ReadonlySet<string> }): Set<string> => {
  const seen = new Set<string>()
  const walk = (fileName: string) => {
    if (seen.has(fileName) || options.stop.has(fileName)) return
    seen.add(fileName)
    const chunk = options.chunks.get(fileName)
    for (const next of [...(chunk?.imports ?? []), ...(chunk?.dynamicImports ?? [])]) walk(next)
  }
  walk(options.from)
  return seen
}

/** The manifest of one build. `hash` digests a string; the build passes SHA-256. */
export const viewManifestOf = async (options: {
  readonly chunks: ReadonlyArray<ManifestChunk>
  readonly tables: ReadonlyArray<ViewTable>
  readonly stylesheet: string | null
  readonly hash: (text: string) => Promise<string>
}): Promise<ViewManifest> => {
  const chunks = new Map(options.chunks.map(chunk => [chunk.fileName, chunk]))
  const tables = new Set(options.tables.map(table => table.fileName))
  const entry = options.chunks.find(chunk => chunk.isEntry)
  if (entry === undefined) throw new Error('the build has no entry chunk, so it has no shell to describe')
  const shellFiles = reach({ from: entry.fileName, chunks, stop: tables })
  const digest = (files: Iterable<string>) => options.hash([...files].toSorted().join('\n'))
  const views: Record<string, string> = {}
  for (const table of options.tables)
    for (const view of table.views) {
      const own = [...reach({ from: view.fileName, chunks, stop: new Set([...tables, ...shellFiles]) })]
      views[`${table.kind}:${view.key}`] = await digest(own)
    }
  const shell = await digest(shellFiles)
  const sorted = Object.fromEntries(Object.entries(views).toSorted(([a], [b]) => a.localeCompare(b)))
  const build = await options.hash(JSON.stringify({ shell, stylesheet: options.stylesheet, views: sorted }))
  return { build, shell, stylesheet: options.stylesheet, views: sorted }
}
