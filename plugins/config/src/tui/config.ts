import { Schema } from 'effect'
import { type ScreenRow, type ScreenSpec, ScreenSpecs } from '@maocode/cli-plugin/tui'

/** Where an effective value came from, weakest first: the file layers this screen can write, and the three it cannot. */
const sources = ['default', 'installation', 'profile', 'project', 'thread', 'env'] as const
const Source = Schema.Literals(sources)
type Source = (typeof sources)[number]

const Layer = Schema.Struct({
  source: Source,
  active: Schema.Boolean,
  value: Schema.Json,
  location: Schema.NullOr(Schema.String),
})
type Layer = Schema.Schema.Type<typeof Layer>

const DiffEntry = Schema.Struct({
  key: Schema.String,
  value: Schema.Json,
  default: Schema.Json,
  hasDefault: Schema.Boolean,
  source: Source,
  layers: Schema.Array(Layer),
  apply: Schema.Literals(['live', 'reconnect', 'restart']),
})

/** `config.diff`: every setting a file or the environment sets, grouped by plugin. */
const Diff = Schema.Struct({
  groups: Schema.Array(Schema.Struct({ plugin: Schema.String, settings: Schema.Array(DiffEntry) })),
  count: Schema.Int,
})

/** `config.search`: the same settings found by key, plugin or description; `modified` keeps the non-defaults only. */
const Search = Schema.Struct({
  hits: Schema.Array(
    Schema.Struct({
      setting: Schema.Struct({
        key: Schema.String,
        plugin: Schema.String,
        value: Schema.Json,
        source: Source,
        apply: Schema.Literals(['live', 'reconnect', 'restart']),
        layers: Schema.Array(Layer),
      }),
      score: Schema.Number,
    }),
  ),
  total: Schema.Int,
})

/** The provenance both reads carry: the value on screen and the layers that set it, this file or one it cannot write. */
interface Provenance {
  readonly key: string
  readonly value: Schema.Json
  readonly source: Source
  readonly apply: string
  readonly layers: ReadonlyArray<Layer>
}

/** The file layers `config.unset` writes: a key comes off the installation or the project file, and off nothing else. */
const fileScopes = ['installation', 'project'] as const
type FileScope = (typeof fileScopes)[number]

/**
 * A setting's value in the few columns a row has: a scalar reads as itself, a list or an object as its JSON, and never a
 * secret (the config plugin stores only `secret:ALIAS` references, which read as they are).
 */
const valueText = (value: Schema.Json): string => {
  const text = typeof value === 'string' ? value : JSON.stringify(value)
  return text === undefined ? 'null' : text.length > 32 ? `${text.slice(0, 31)}…` : text
}

/** A row's right column: the value, the layer that set it, and the restart it needs when it is not live. */
const detailOf = (setting: { readonly value: Schema.Json; readonly source: string; readonly apply: string }) =>
  `${valueText(setting.value)} · ${setting.source}${setting.apply === 'live' ? '' : ` · ${setting.apply} at restart`}`

/**
 * The scope `u` writes for one setting: the layer that names the value on screen, when that layer is a file this screen
 * edits. Both lists go through here, so a filtered row unsets exactly what the same row unsets in the whole list.
 */
const scopeOf = (setting: Provenance): FileScope | null => {
  const owner = setting.layers.find(layer => layer.active && layer.source === setting.source)
  return owner?.source === 'installation' || owner?.source === 'project' ? owner.source : null
}

/**
 * Why `u` cannot write the value on screen, and the one step that changes it instead. The source names itself: the
 * environment is the environment, a profile is a file to edit, a project that does not load is a `mao trust` away, and
 * none of them is reported as the others.
 */
const uneditable = (setting: Provenance): string => {
  const { key } = setting
  if (setting.source === 'env') return `${key} is set by the environment: change its variable where the runtime starts, and this list follows`
  const owner = setting.layers.find(layer => layer.active && layer.source === setting.source)
  // A profile or a thread layer holds it: both are changed where they are written, never from a list of files.
  if (owner !== undefined) return `${key} is set by the ${owner.source}${owner.location === null ? '' : ` (${owner.location})`}: change it there`
  const inactive = [...new Set(setting.layers.filter(layer => !layer.active).map(layer => layer.source))]
  if (inactive.length > 0) return `${key} is set by a ${inactive.join(' and ')} that does not load here: \`mao trust\` loads it`
  return `${key} is at its default: \`mao config set ${key} <value>\``
}

/** What a row's `u` takes: the file scope to unset, or the sentence that says why there is none. */
const unsetData = (setting: Provenance): Schema.Json => {
  const scope = scopeOf(setting)
  return { key: setting.key, scope, why: scope === null ? uneditable(setting) : '' }
}

const rowOf = (entry: Schema.Schema.Type<typeof DiffEntry>, plugin: string): ScreenRow => ({
  key: entry.key,
  label: entry.key,
  detail: detailOf(entry),
  section: plugin,
  data: unsetData(entry),
})

/** Every setting that differs from its default, one section per plugin: the list `mao config diff` prints. */
const diffRows = (output: Schema.Json): ReadonlyArray<ScreenRow> => {
  const diff = ScreenSpecs.decode(Diff, output)
  const rows = diff.groups.flatMap(group => group.settings.map(entry => rowOf(entry, group.plugin)))
  if (rows.length > 0) return rows
  // Nothing changed: one row says so and names the command that changes something, instead of an empty box.
  return [{ key: '', label: 'Everything is at its default', detail: 'mao config set <key> <value>', section: '', data: {} }]
}

/** The query's own rows: `config.search` with `modified`, so the filter never lists a setting nobody changed. */
const searchRows = (output: Schema.Json): ReadonlyArray<ScreenRow> => {
  const search = ScreenSpecs.decode(Search, output)
  const rows = search.hits.map(hit => ({
    key: hit.setting.key,
    label: hit.setting.key,
    detail: detailOf(hit.setting),
    section: hit.setting.plugin,
    // The hit carries the same provenance the diff entry does, so `u` reads the same policy here, not a second one.
    data: unsetData(hit.setting),
  }))
  if (rows.length > 0) return rows
  return [{ key: '', label: 'No setting matches', detail: 'esc clears the filter', section: '', data: {} }]
}

/** The layer `u` edits: `config.unset` takes the key off the file the setting came from, at the scope its row names. */
const unsetInput = (row: ScreenRow): Schema.Json => {
  // The row that says everything is at its default carries no key, so the decode allows one before the sentence below.
  const UnsetRow = Schema.Struct({
    key: Schema.optionalKey(Schema.String),
    scope: Schema.optionalKey(Schema.NullOr(Schema.Literals(fileScopes))),
    why: Schema.optionalKey(Schema.String),
  })
  const { key = '', scope = null, why = '' } = ScreenSpecs.decode(UnsetRow, row.data)
  if (key === '') throw new Error('there is no setting on this row to unset')
  if (scope === null) throw new Error(why === '' ? `${key} has no file this screen can unset` : why)
  return { key, scope }
}

/**
 * Settings › Config for a terminal: what this installation changed away from the defaults, one row per setting grouped by
 * plugin, `/` narrowing the list through `config.search` and `u` — twice — putting the highlighted key back on its
 * default. It is the same read `mao config diff` prints and the same write `mao config unset` makes: no editor, and
 * nothing a person cannot see first. `/config` and the palette's "Open Config" row open it.
 */
const configScreen: ScreenSpec = {
  id: 'config',
  title: 'Config',
  slash: 'config',
  load: { operation: 'config.diff', input: () => ({}) },
  filter: { operation: 'config.search', input: query => ({ query, modified: true }), rows: searchRows },
  rows: diffRows,
  actions: [
    {
      key: 'u',
      label: 'Unset',
      operation: 'config.unset',
      input: unsetInput,
      confirm: true,
      after: 'reload',
    },
  ],
}

export default configScreen
