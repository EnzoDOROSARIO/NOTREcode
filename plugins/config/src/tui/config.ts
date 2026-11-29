import { Schema } from 'effect'
import { type ScreenRow, type ScreenSpec, ScreenSpecs } from '@maocode/cli-plugin/tui'

const Layer = Schema.Struct({
  source: Schema.Literals(['default', 'installation', 'profile', 'project', 'thread', 'env']),
  active: Schema.Boolean,
  value: Schema.Json,
  location: Schema.NullOr(Schema.String),
})

const DiffEntry = Schema.Struct({
  key: Schema.String,
  value: Schema.Json,
  default: Schema.Json,
  hasDefault: Schema.Boolean,
  source: Schema.Literals(['default', 'installation', 'profile', 'project', 'thread', 'env']),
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
        source: Schema.Literals(['default', 'installation', 'profile', 'project', 'thread', 'env']),
        apply: Schema.Literals(['live', 'reconnect', 'restart']),
      }),
      score: Schema.Number,
    }),
  ),
  total: Schema.Int,
})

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

/** The settings a person would unset here: the file layers this screen can edit, never the environment. */
const scopeOf = (entry: Schema.Schema.Type<typeof DiffEntry>): 'installation' | 'project' | null => {
  const active = entry.layers.filter(layer => layer.active && (layer.source === 'installation' || layer.source === 'project'))
  if (active.some(layer => layer.source === 'installation')) return 'installation'
  return active.some(layer => layer.source === 'project') ? 'project' : null
}

const rowOf = (entry: Schema.Schema.Type<typeof DiffEntry>, plugin: string): ScreenRow => ({
  key: entry.key,
  label: entry.key,
  detail: detailOf(entry),
  section: plugin,
  data: { key: entry.key, scope: scopeOf(entry) },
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
    data: { key: hit.setting.key, scope: null },
  }))
  if (rows.length > 0) return rows
  return [{ key: '', label: 'No setting matches', detail: 'esc clears the filter', section: '', data: {} }]
}

/** The layer `u` edits: `config.unset` takes the key off the file the setting came from, at the scope its row names. */
const unsetInput = (row: ScreenRow): Schema.Json => {
  // The row that says everything is at its default carries no key, so the decode allows one before the sentence below.
  const UnsetRow = Schema.Struct({
    key: Schema.optionalKey(Schema.String),
    scope: Schema.optionalKey(Schema.NullOr(Schema.Literals(['installation', 'project']))),
  })
  const { key = '', scope = null } = ScreenSpecs.decode(UnsetRow, row.data)
  if (key === '') throw new Error('there is no setting on this row to unset')
  if (scope === null)
    throw new Error(`${key} comes from the environment: unset its variable where the runtime starts, or override it with \`mao config set ${key} <value>\``)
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
