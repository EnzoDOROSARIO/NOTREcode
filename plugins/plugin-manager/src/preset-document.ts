import type { Pack, PackPlugin } from './contracts.ts'

/**
 * The plugins the presets switch. Every one is a built-in this test runtime and the `mao` CLI both serve, so a preset is
 * plannable everywhere: `models`, `tools`, `memory`, `instructions` and `workspace` are capability entries only the CLI
 * catalog carries, and naming one here would make the preset fail to plan in a runtime without it.
 */
const coding: ReadonlyArray<PackPlugin> = [{ id: 'agent-loop' }]

const threading: ReadonlyArray<PackPlugin> = [{ id: 'threads' }, { id: 'runs' }, { id: 'inbox' }]

/** One named recipe: a pack document, with one sentence and a stable version. */
export interface Preset {
  readonly name: 'essentials' | 'daily' | 'team'
  readonly version: string
  readonly description: string
  readonly pack: Pack
}

const preset = (options: {
  readonly name: Preset['name']
  readonly version: string
  readonly description: string
  readonly plugins: ReadonlyArray<PackPlugin>
}): Preset => ({
  name: options.name,
  version: options.version,
  description: options.description,
  pack: { name: options.name, description: options.description, plugins: [...options.plugins] },
})

/**
 * The named presets (candidates from `.tmp/plans/discover.md`, lead-owned contents): each is a pack document, so the
 * user previews its exact items, applies it in one reload and undoes it from the installation record. `everything` is
 * not listed: it is `coding-default` plus `multiplayer-server`, which `packs.list` already names, and one preset that
 * switched every plugin would also switch those the user deliberately left off.
 *
 * A preset only names plugins, their switches and their config: applying one never carries a removal.
 */
const builtinPresets: ReadonlyArray<Preset> = [
  preset({
    name: 'essentials',
    version: '1.0.0',
    description: 'The smallest recipe: the agent loop, with no optional plugin switched on.',
    plugins: [{ id: 'agent-loop' }],
  }),
  preset({
    name: 'daily',
    version: '1.0.0',
    description: 'Day-to-day coding: the agent loop, as essentials leaves it; add a model account, tools and a workspace with `mao setup`.',
    plugins: coding,
  }),
  preset({
    name: 'team',
    version: '1.0.0',
    description: 'A shared installation: the agent loop, plus threads, durable runs and the attention inbox.',
    plugins: [...coding, ...threading],
  }),
]

/** The named presets, as lookups: a preset by name, its plugin ids, and whether a name is one (`coding-default` is a pack, not a preset). */
export class Presets {
  static readonly all = builtinPresets
  static readonly byName = (name: string): Preset | undefined => builtinPresets.find(each => each.name === name)
  static readonly pluginsOf = (name: string): ReadonlyArray<string> => Presets.byName(name)?.pack.plugins.map(plugin => plugin.id) ?? []
  static readonly has = (name: string): boolean => Presets.byName(name) !== undefined
}
