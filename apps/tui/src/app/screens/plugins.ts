import { Schema } from 'effect'
import { type ScreenRow, type ScreenSpec, ScreenSpecs } from './spec.ts'

const Requirement = Schema.Struct({
  kind: Schema.String,
  id: Schema.String,
  wanted: Schema.optionalKey(Schema.String),
  found: Schema.optionalKey(Schema.String),
  fix: Schema.String,
})

const PluginSummary = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  kind: Schema.Literals(['builtin', 'installed', 'hot']),
  status: Schema.Literals(['enabled', 'settings-only', 'disabled', 'failed', 'pending']),
  version: Schema.NullOr(Schema.String),
  source: Schema.String,
  exposes: Schema.Array(Schema.String),
  missing: Schema.Array(Requirement),
  diagnostics: Schema.Array(Schema.String),
})

const PluginDetail = Schema.Struct({
  description: Schema.String,
  status: Schema.Literals(['enabled', 'settings-only', 'disabled', 'failed', 'pending']),
  kind: Schema.Literals(['builtin', 'installed', 'hot']),
  version: Schema.NullOr(Schema.String),
  source: Schema.String,
  exposes: Schema.Array(Schema.String),
  config: Schema.NullOr(Schema.Json),
  requires: Schema.Array(Schema.String),
  missing: Schema.Array(Requirement),
  settings: Schema.Struct({
    installation: Schema.Struct({ enabled: Schema.NullOr(Schema.Boolean), config: Schema.NullOr(Schema.Json) }),
    project: Schema.NullOr(Schema.Struct({ enabled: Schema.NullOr(Schema.Boolean), config: Schema.NullOr(Schema.Json) })),
  }),
  steps: Schema.Array(Schema.Struct({ title: Schema.String, status: Schema.String, hint: Schema.String })),
  diagnostics: Schema.Array(Schema.String),
})

const RowKey = Schema.Struct({ id: Schema.String })

const idOf = (row: ScreenRow) => ScreenSpecs.decode(RowKey, row.data).id

/** A plugin at a glance: serving, settings only, configured off, broken, or waiting for a host that loads plugin files. */
const glyphs = {
  enabled: '●',
  'settings-only': '·',
  disabled: '○',
  failed: '✗',
  pending: '◌',
} satisfies Record<Schema.Schema.Type<typeof PluginSummary>['status'], string>

const rows = (output: Schema.Json): ReadonlyArray<ScreenRow> =>
  ScreenSpecs.decode(Schema.Array(PluginSummary), output).map(plugin => ({
    key: plugin.id,
    label: `${glyphs[plugin.status]} ${plugin.name}`,
    detail: `${plugin.kind} · ${plugin.version ?? 'no version'} · ${plugin.exposes.length} ${plugin.exposes.length === 1 ? 'op' : 'ops'}${
      plugin.status === 'settings-only' ? ' · settings only' : ''
    }${plugin.missing.length === 0 ? '' : ` · ${plugin.missing.length} missing`}${
      plugin.status === 'failed' ? ` · ${plugin.diagnostics[0] ?? 'not serving'}` : ''
    }`,
    section: plugin.status,
    data: { id: plugin.id },
  }))

/** A status as a person reads it: `settings-only` is a neutral state, not a hyphenated identifier. */
const statusText = (status: Schema.Schema.Type<typeof PluginSummary>['status']) => (status === 'settings-only' ? 'settings only' : status)

/** What a scope's settings say: unset (the plugin's defaults), on, or off, with its own config. */
const scopeText = (scope: { readonly enabled: boolean | null; readonly config: Schema.Json }) => {
  const state = scope.enabled === null ? 'inherits' : scope.enabled ? 'on' : 'off'
  return `${state}${scope.config === null ? '' : ' with a config'}`
}

/** One plugin in full: what it serves, what it requires, its config and the onboarding steps it still wants. */
const infoText = (output: Schema.Json): string => {
  const detail = ScreenSpecs.decode(PluginDetail, output)
  const exposes = detail.exposes.length === 0 ? 'no operation' : `${detail.exposes.length} operations`
  return [
    detail.description,
    '',
    `${statusText(detail.status)} · ${detail.kind} · ${detail.version ?? 'no version'}`,
    `source: ${detail.source}`,
    `serves: ${exposes}${detail.exposes.length === 0 ? '' : ` (${detail.exposes.slice(0, 5).join(', ')}${detail.exposes.length > 5 ? ', …' : ''})`}`,
    `config: ${detail.config === null ? 'the defaults' : JSON.stringify(detail.config)}`,
    ...(detail.requires.length === 0 ? [] : [`requires: ${detail.requires.join(', ')}`]),
    ...detail.missing.map(
      requirement => `missing ${requirement.kind} ${requirement.id}${requirement.wanted === undefined ? '' : ` (${requirement.wanted})`} → ${requirement.fix}`,
    ),
    `settings: installation ${scopeText(detail.settings.installation)}${
      detail.settings.project === null ? '' : ` · project ${scopeText(detail.settings.project)}`
    }`,
    ...(detail.steps.length === 0 ? [] : ['onboarding:', ...detail.steps.map(step => ` ${step.status} ${step.title} — ${step.hint}`)]),
    ...detail.diagnostics,
  ].join('\n')
}

/** Every plugin grouped by whether it serves (Tab moves between the groups): `i` its detail, `e` / `x` to switch it on or off. */
export const pluginsScreen: ScreenSpec = {
  id: 'plugins',
  title: 'Plugins',
  slash: 'plugins',
  load: { operation: 'plugins.list', input: () => ({}) },
  rows,
  actions: [
    {
      key: 'i',
      label: 'Info',
      operation: 'plugins.info',
      input: row => ({ id: idOf(row) }),
      confirm: false,
      after: 'result',
      format: infoText,
    },
    {
      key: 'e',
      label: 'Enable',
      operation: 'plugins.enable',
      input: row => ({ id: idOf(row) }),
      confirm: true,
      after: 'reload',
    },
    {
      key: 'x',
      label: 'Disable',
      operation: 'plugins.disable',
      input: row => ({ id: idOf(row) }),
      confirm: true,
      after: 'reload',
    },
  ],
}
