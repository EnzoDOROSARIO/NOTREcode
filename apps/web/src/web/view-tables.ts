import type { IslandModule } from '@notrecode/web-plugin'
import type { IslandEvents, IslandParams } from './effect-ui/island.ts'
import type { KernelClient } from './kernel-client.ts'
import type { ShellBodyRequirements } from './shell/shell-layout.ts'

/**
 * The page's two view tables, the only way its views load (`view-manifest.ts`): the built-in islands
 * (`effect-ui/island-loaders.ts`) and the plugins' (`plugin-islands.gen.ts`). At first the page's own; once a newer build
 * is served and its shell is the page's own, `adopt` points them at that build's tables, so the next load of a view
 * fetches its new chunk (`build-skew.ts` swaps the drawn ones). Each view also says here which layout keys draw it, so a
 * swap knows which bodies to load again.
 */

export interface IslandTable {
  readonly loadIsland: (id: string) => Promise<IslandModule<IslandEvents, KernelClient | IslandParams>>
}

export type PluginTable = Readonly<Record<string, () => Promise<{ readonly default: IslandModule<unknown, ShellBodyRequirements> }>>>

export interface Tables {
  readonly islands: () => Promise<IslandTable>
  readonly plugins: () => Promise<PluginTable>
}

let current: Tables = {
  islands: () => import('./effect-ui/island-loaders.ts'),
  plugins: () => import('./plugin-islands.gen.ts').then(module => module.pluginIslands),
}

/** Manifest key (`island:<id>`, `plugin:<module>`) → the layout keys that drew it on this page. */
const drawn = new Map<string, Set<string>>()

export const ViewTables = {
  islands: (): Promise<IslandTable> => current.islands(),
  plugins: (): Promise<PluginTable> => current.plugins(),
  adopt: (tables: Tables): void => {
    current = tables
  },
  /** A built-in island drawn under its id (its panel kind). */
  drewIsland: (id: string): void => record(`island:${id}`, id),
  /** A plugin island drawn as a panel (its id) or a slot item (`slot:<slot>/<id>`, the layout's slot key). */
  drewPlugin: (entry: { readonly id: string; readonly module: string; readonly slot?: string | undefined }): void =>
    record(`plugin:${entry.module}`, entry.slot === undefined ? entry.id : `slot:${entry.slot}/${entry.id}`),
  /** The layout keys that drew the view under a manifest key. */
  drawnBy: (key: string): ReadonlyArray<string> => [...(drawn.get(key) ?? [])],
}

const record = (key: string, layoutKey: string) => {
  const keys = drawn.get(key) ?? new Set<string>()
  keys.add(layoutKey)
  drawn.set(key, keys)
}
