import { Result, Schema } from 'effect'
import { type ScreenRow, type ScreenSpec, ScreenSpecs } from './spec.ts'
import { TextKit } from '@notrecode/runtime-contracts/text'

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
  core: Schema.optionalKey(Schema.Boolean),
  hosts: Schema.optionalKey(Schema.Array(Schema.String)),
})

/** What a disable leaves for the person to do, from the plugin that knows (`ChangeResult.followUps`). */
const Disabled = Schema.Struct({
  followUps: Schema.optionalKey(Schema.Array(Schema.Struct({ plugin: Schema.String, message: Schema.String, next: Schema.String }))),
})

/** The follow-ups of a disable as one line, like the CLI's `… Next: …`; empty when nothing was left behind. */
const followUpsText = (output: Schema.Json): string =>
  (ScreenSpecs.decode(Disabled, output).followUps ?? []).map(followUp => `${followUp.message} · next: ${followUp.next}`).join(' · ')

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

/** One `plugins.history` entry: an attempt to serve a set of plugin files, and what it holds. */
const Version = Schema.Struct({
  id: Schema.Number,
  status: Schema.Literals(['active', 'good', 'rejected', 'reverted']),
  files: Schema.Record(Schema.String, Schema.String),
  reason: Schema.optionalKey(Schema.String),
})

const PluginRow = Schema.Struct({ id: Schema.String, locked: Schema.optionalKey(Schema.Boolean) })
const VersionRow = Schema.Struct({ to: Schema.Number })

const pluginOf = (row: ScreenRow) => ScreenSpecs.decode(PluginRow, row.data)
const versionOf = (row: ScreenRow) => ScreenSpecs.decode(VersionRow, row.data)

/** Whether a row names a plugin (the keys that act on one plugin's settings) or one of its file versions. */
const isPluginRow = (row: ScreenRow) => Result.isSuccess(Schema.decodeUnknownResult(PluginRow)(row.data))
const isVersionRow = (row: ScreenRow) => Result.isSuccess(Schema.decodeUnknownResult(VersionRow)(row.data))

/** A plugin at a glance: serving, settings only, configured off, broken, or waiting for a host that loads plugin files. */
const glyphs = {
  enabled: '●',
  'settings-only': '·',
  disabled: '○',
  failed: '✗',
  pending: '◌',
} satisfies Record<Schema.Schema.Type<typeof PluginSummary>['status'], string>

/** A version as the history records it: the one serving, one that served before it, one that never loaded, one reverted away from. */
const versionGlyphs = {
  active: '●',
  good: '·',
  rejected: '✗',
  reverted: '↺',
} satisfies Record<Schema.Schema.Type<typeof Version>['status'], string>

/** The versions this history holds, oldest first, without the entries that hold no file (a boot with no plugin files). */
const versionsOf = (output: Schema.Json | undefined): ReadonlyArray<Schema.Schema.Type<typeof Version>> =>
  output === undefined ? [] : ScreenSpecs.decode(Schema.Array(Version), output).filter(entry => Object.keys(entry.files).length > 0)

const filesText = (files: Readonly<Record<string, string>>) => {
  const names = Object.keys(files)
  return names.length === 1 ? (names[0] ?? '') : `${names.length} files`
}

const rows = (output: Schema.Json, also?: Schema.Json): ReadonlyArray<ScreenRow> => {
  const versions = versionsOf(also)
  const plugins = ScreenSpecs.decode(Schema.Array(PluginSummary), output).map(plugin => ({
    key: plugin.id,
    label: `${glyphs[plugin.status]} ${plugin.name}`,
    detail: `${plugin.kind} · ${plugin.version ?? 'no version'} · ${TextKit.plural({ count: plugin.exposes.length, one: 'op' })}${
      plugin.status === 'settings-only' ? ' · settings only' : ''
    }${plugin.missing.length === 0 ? '' : ` · ${plugin.missing.length} missing`}${
      plugin.status === 'failed' ? ` · ${plugin.diagnostics[0] ?? 'not serving'}` : ''
    }`,
    section: plugin.status,
    // The terminal offers no Disable for a core plugin or one that hosts it (owner r26 #6): `notre plugins disable` still does.
    data: { id: plugin.id, locked: plugin.core === true || plugin.hosts?.includes('tui') === true },
  }))
  // Newest first: the version a person goes back to is under the one serving now.
  const history = [...versions].reverse().map(entry => ({
    key: `version:${entry.id}`,
    label: `${versionGlyphs[entry.status]} #${entry.id} ${entry.status}`,
    detail: `${filesText(entry.files)}${entry.reason === undefined ? '' : ` · ${entry.reason}`}`,
    section: 'versions',
    data: { to: entry.id },
  }))
  return [...plugins, ...history]
}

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

/**
 * Every plugin grouped by whether it serves, then the plugin file versions the history holds (Tab moves between the
 * groups): `i` its detail, `e` / `x` to switch it on or off, `c` its config form, `r` to serve a version again.
 */
export const pluginsScreen: ScreenSpec = {
  id: 'plugins',
  title: 'Plugins',
  slash: 'plugins',
  load: { operation: 'plugins.list', input: () => ({}) },
  also: {
    operation: 'plugins.history',
    input: () => ({}),
    // Only a host that loaded a plugin file holds versions, and only it answers `plugins.history`: a connection that
    // loads no plugin file (the SDK's default) would otherwise fail the whole screen.
    when: output => ScreenSpecs.decode(Schema.Array(PluginSummary), output).some(plugin => plugin.kind === 'hot'),
  },
  rows,
  actions: [
    {
      key: 'i',
      label: 'Info',
      operation: 'plugins.info',
      input: row => ({ id: pluginOf(row).id }),
      confirm: false,
      after: 'result',
      format: infoText,
      appliesTo: isPluginRow,
    },
    {
      key: 'e',
      label: 'Enable',
      operation: 'plugins.enable',
      input: row => ({ id: pluginOf(row).id }),
      confirm: true,
      after: 'reload',
      appliesTo: isPluginRow,
    },
    {
      key: 'x',
      label: 'Disable',
      operation: 'plugins.disable',
      input: row => ({ id: pluginOf(row).id }),
      confirm: true,
      after: 'reload',
      format: followUpsText,
      appliesTo: row => isPluginRow(row) && pluginOf(row).locked !== true,
    },
    {
      // The form opens on this row's id, holding `config: null` (the defaults): the person edits it and presses Enter.
      key: 'c',
      label: 'Config',
      operation: 'plugins.configure',
      input: row => ({ id: pluginOf(row).id, config: null }),
      confirm: false,
      after: 'form',
      appliesTo: isPluginRow,
    },
    {
      // The row is one version of the plugin files: serving it again writes that version back to disk first.
      key: 'r',
      label: 'Revert',
      operation: 'plugins.revert',
      input: row => ({ to: versionOf(row).to, restoreFiles: true }),
      confirm: true,
      after: 'reload',
      appliesTo: isVersionRow,
    },
  ],
}
