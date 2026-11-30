import { defineOperation } from '@maocode/kernel'
import { ConfigStoreFailure, PendingRestart, SettingApply, SettingDeprecation } from '@maocode/runtime/schemas'
import { Schema } from 'effect'

export { ConfigStoreFailure }

/**
 * Configuration as operations: the settings registry, provenance, diff, search, export and import. The CLI
 * (`mao config …`), the web Settings page, agents and MCP call the same contracts.
 */

/** Where a value may be written. `thread` values live per thread and are read through `config.get { thread }`. */
export const configScopes = ['installation', 'project', 'thread'] as const
export const ConfigScope = Schema.Literals(configScopes)
export type ConfigScope = typeof ConfigScope.Type

/** Where an effective value came from, weakest first. */
export const ValueSource = Schema.Literals(['default', 'installation', 'profile', 'project', 'thread', 'env'])
export type ValueSource = typeof ValueSource.Type

/**
 * `live`: the running process applies it at once (a new generation, or the next read). `reconnect`: applied at once, but
 * clients or workers on the old address reconnect. `restart`: kept until the process restarts. One-shot `mao` commands
 * always read the current value.
 */
export const ApplyMode = SettingApply
export type ApplyMode = typeof ApplyMode.Type

/** What the running runtime did with a write: the generation it swapped in, what waits for a restart, or why it kept the old settings. */
export const Applied = Schema.Struct({
  /** `null` when nothing that applies live changed. */
  generation: Schema.NullOr(Schema.Number),
  pendingRestart: Schema.Array(PendingRestart),
  /** The write is saved but the runtime kept its previous settings (a missing secret, a port in use): what to fix. */
  failed: Schema.NullOr(Schema.Struct({ message: Schema.String, hint: Schema.String })),
})
export type Applied = typeof Applied.Type

/** A JSON Schema object, as `Schema.toJsonSchemaDocument` produces it. */
const JsonSchemaObject = Schema.Record(Schema.String, Schema.Json)

export const SettingInfo = Schema.Struct({
  /** `server.port` for runtime settings, `<plugin>.<field>` for a plugin's, `<plugin>.enabled` for its switch. */
  key: Schema.String,
  plugin: Schema.String,
  description: Schema.String,
  /** The key path inside the scope's file. */
  path: Schema.Array(Schema.String),
  scopes: Schema.Array(ConfigScope),
  apply: ApplyMode,
  /** The value holds credentials as `secret:ALIAS` references only. */
  secret: Schema.Boolean,
  /** False when the plugin computes its default at run time: the effective value is then `null` until a layer sets it. */
  hasDefault: Schema.Boolean,
  default: Schema.Json,
  /** An environment variable that overrides every file. */
  env: Schema.NullOr(Schema.String),
  jsonSchema: JsonSchemaObject,
  /** The Schema field's `maocode/deprecated` annotation: the setting still resolves, and the diff says how to move off it. */
  deprecated: Schema.optionalKey(SettingDeprecation),
})
export type SettingInfo = typeof SettingInfo.Type

export const PluginSettings = Schema.Struct({
  id: Schema.String,
  /** What a person reads as the group's heading: the plugin's own name (`Agent presets`), never its id. Absent when one key's answer carries no plugin row to title. */
  title: Schema.optionalKey(Schema.String),
  description: Schema.String,
  settings: Schema.Array(SettingInfo),
})
export type PluginSettings = typeof PluginSettings.Type

export const LayerValue = Schema.Struct({
  source: ValueSource,
  /** False for a project layer the runtime does not load (the project is not trusted). */
  active: Schema.Boolean,
  value: Schema.Json,
  /** The file (or store key) this layer lives in; `null` for defaults and the environment. */
  location: Schema.NullOr(Schema.String),
})
export type LayerValue = typeof LayerValue.Type

export const EffectiveSetting = Schema.Struct({
  key: Schema.String,
  plugin: Schema.String,
  value: Schema.Json,
  source: ValueSource,
  default: Schema.Json,
  hasDefault: Schema.Boolean,
  /** A file layer or the environment sets it (a value equal to the default still counts, as in VS Code). */
  modified: Schema.Boolean,
  /** Every layer that sets it, weakest first. */
  layers: Schema.Array(LayerValue),
  apply: ApplyMode,
  scopes: Schema.Array(ConfigScope),
  secret: Schema.Boolean,
  description: Schema.String,
  /** A merge rule worth knowing: the stricter approval wins, directories concatenate, a project replaces a plugin's whole config. */
  note: Schema.NullOr(Schema.String),
  /** The Schema field's `maocode/deprecated` annotation, when it carries one. */
  deprecated: Schema.optionalKey(SettingDeprecation),
})
export type EffectiveSetting = typeof EffectiveSetting.Type

const Where = {
  /** Default: the runtime's project. `null` reads no project layer. */
  project: Schema.optionalKey(Schema.NullOr(Schema.String)),
  /** Adds the thread layer for this thread. */
  thread: Schema.optionalKey(Schema.String),
}

export class ConfigKeyUnknown extends Schema.TaggedError<ConfigKeyUnknown>()('ConfigKeyUnknown', {
  key: Schema.String,
  suggestions: Schema.Array(Schema.String),
  message: Schema.String,
  hint: Schema.String,
}) {}

export class ConfigScopeRefused extends Schema.TaggedError<ConfigScopeRefused>()('ConfigScopeRefused', {
  key: Schema.String,
  scope: ConfigScope,
  message: Schema.String,
  hint: Schema.String,
}) {}

/** The value, or the file it would produce, does not decode against the setting's Schema. */
export class ConfigValueInvalid extends Schema.TaggedError<ConfigValueInvalid>()('ConfigValueInvalid', {
  key: Schema.NullOr(Schema.String),
  message: Schema.String,
  hint: Schema.String,
}) {}

export class ConfigImportInvalid extends Schema.TaggedError<ConfigImportInvalid>()('ConfigImportInvalid', {
  message: Schema.String,
  hint: Schema.String,
}) {}

/** `apply: true` without `confirm: true`: an import rewrites config files, so it is never applied by default. */
export class ConfigConfirmationRequired extends Schema.TaggedError<ConfigConfirmationRequired>()('ConfigConfirmationRequired', {
  message: Schema.String,
  hint: Schema.String,
}) {}

const ReadErrors = Schema.Union([ConfigKeyUnknown, ConfigStoreFailure, ConfigValueInvalid])
const WriteErrors = Schema.Union([ConfigKeyUnknown, ConfigScopeRefused, ConfigValueInvalid, ConfigStoreFailure])

export const configSchema = defineOperation({
  id: 'config.schema',
  kind: 'query',
  description:
    'The settings registry: every plugin with its settings (key, description, JSON Schema, default, scopes, live, reconnect or restart, secret). Filter by plugin or key.',
  input: Schema.Struct({ plugin: Schema.optionalKey(Schema.String), key: Schema.optionalKey(Schema.String) }),
  output: Schema.Struct({ plugins: Schema.Array(PluginSettings) }),
  error: ConfigKeyUnknown,
})

export const configGet = defineOperation({
  id: 'config.get',
  kind: 'query',
  description:
    'Effective values with where each came from (default, installation, project, thread or env) and every layer that sets it. Without key: every setting, or one plugin with `plugin`.',
  input: Schema.Struct({ key: Schema.optionalKey(Schema.String), plugin: Schema.optionalKey(Schema.String), ...Where }),
  output: Schema.Struct({ settings: Schema.Array(EffectiveSetting) }),
  error: ReadErrors,
})

export const SetResult = Schema.Struct({
  key: Schema.String,
  scope: ConfigScope,
  location: Schema.String,
  previous: Schema.NullOr(Schema.Json),
  value: Schema.NullOr(Schema.Json),
  apply: ApplyMode,
  /** True when a running process (`mao serve`, the web app) keeps the old value until it restarts. */
  restartRequired: Schema.Boolean,
  effective: EffectiveSetting,
  note: Schema.NullOr(Schema.String),
  /** How the running runtime applied it; `null` for a thread value (read per call) or without a live runtime. */
  live: Schema.NullOr(Applied),
})
export type SetResult = typeof SetResult.Type

const ScopeInput = {
  /** Default `installation`. */
  scope: Schema.optionalKey(ConfigScope),
  ...Where,
}

export const configSet = defineOperation({
  id: 'config.set',
  kind: 'mutation',
  description:
    'Write one setting at a scope (installation by default), validated against its Schema before anything is written. Run only when the user asked to change configuration. A running runtime applies it at once (a new generation) unless the setting is restart-only; the result says which.',
  input: Schema.Struct({ key: Schema.String, value: Schema.Json, ...ScopeInput }),
  output: SetResult,
  error: WriteErrors,
})

export const configUnset = defineOperation({
  id: 'config.unset',
  kind: 'mutation',
  description: 'Remove one setting from a scope so it inherits again (reset to default). Run only when the user asked.',
  input: Schema.Struct({ key: Schema.String, ...ScopeInput }),
  output: SetResult,
  error: WriteErrors,
})

export const DiffEntry = Schema.Struct({
  key: Schema.String,
  value: Schema.Json,
  default: Schema.Json,
  hasDefault: Schema.Boolean,
  source: ValueSource,
  layers: Schema.Array(LayerValue),
  apply: ApplyMode,
  /** The Schema field's `maocode/deprecated` annotation, when it carries one. */
  deprecated: Schema.optionalKey(SettingDeprecation),
})
export type DiffEntry = typeof DiffEntry.Type

export const DiffGroup = Schema.Struct({ plugin: Schema.String, settings: Schema.Array(DiffEntry) })

export const configDiff = defineOperation({
  id: 'config.diff',
  kind: 'query',
  description: 'Everything that differs from the defaults (every setting a file or the environment sets), grouped by plugin, with its source.',
  input: Schema.Struct({ plugins: Schema.optionalKey(Schema.Array(Schema.String)), ...Where }),
  output: Schema.Struct({
    groups: Schema.Array(DiffGroup),
    count: Schema.Int,
    /** Modified settings whose Schema field carries `maocode/deprecated`, and whether `removeAfter` has passed. */
    stale: Schema.optionalKey(
      Schema.Array(Schema.Struct({ key: Schema.String, plugin: Schema.String, deprecated: SettingDeprecation, removalPassed: Schema.Boolean })),
    ),
  }),
  error: ReadErrors,
})

export const SearchHit = Schema.Struct({ setting: EffectiveSetting, score: Schema.Number })

export const configSearch = defineOperation({
  id: 'config.search',
  kind: 'query',
  description:
    'Find settings by key, plugin or description: every word must match (case and accents ignored). `@modified` in the query, or `modified: true`, keeps only non-defaults.',
  input: Schema.Struct({
    query: Schema.String,
    modified: Schema.optionalKey(Schema.Boolean),
    limit: Schema.optionalKey(Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 500 }))),
    ...Where,
  }),
  output: Schema.Struct({ hits: Schema.Array(SearchHit), total: Schema.Int }),
  error: ReadErrors,
})

/** One exported value: the layer that set it and the value, never a secret (only `secret:ALIAS` references). */
export const ExportedSetting = Schema.Struct({ key: Schema.String, scope: ConfigScope, value: Schema.Json })
export type ExportedSetting = typeof ExportedSetting.Type

export const ExportedPlugins = Schema.Struct({
  /** Built-ins whose switch differs from its default (every built-in with `full: true`): what the importing side needs to change. */
  builtin: Schema.Array(Schema.Struct({ id: Schema.String, enabled: Schema.Boolean, enabledByDefault: Schema.Boolean })),
  /** Plugin directories the configuration loads hot plugins from. */
  directories: Schema.Array(Schema.String),
  /** `plugins.list`'s rows when a plugin manager serves it: installed and hot plugins only (built-ins too with `full: true`). */
  installed: Schema.NullOr(Schema.Json),
})
export type ExportedPlugins = typeof ExportedPlugins.Type

export const configExportFormat = 'maocode.config'
export const configExportVersion = 1

/** The shareable document. Versioned: an importer refuses a `version` it does not know, with the upgrade hint. */
export const ConfigExport = Schema.Struct({
  format: Schema.Literal(configExportFormat),
  version: Schema.Literal(configExportVersion),
  exportedAt: Schema.String,
  selection: Schema.Struct({ plugins: Schema.NullOr(Schema.Array(Schema.String)), keys: Schema.NullOr(Schema.Array(Schema.String)) }),
  settings: Schema.Array(ExportedSetting),
  plugins: Schema.NullOr(ExportedPlugins),
  /** The `secret:ALIAS` references the settings use: the importing side provides their values (`MAOCODE_SECRET_<ALIAS>`). */
  secrets: Schema.Array(Schema.String),
})
export type ConfigExport = typeof ConfigExport.Type

export const ExportResult = Schema.Struct({
  document: ConfigExport,
  /** `mao1.<base64url gzip>` when the document is small enough to paste (`config.shareMaxBytes`), else `null`. */
  share: Schema.NullOr(Schema.String),
  bytes: Schema.Int,
  /** Values that looked like a credential and were replaced by a `secret:` placeholder instead of being exported. */
  redacted: Schema.Array(Schema.String),
})
export type ExportResult = typeof ExportResult.Type

export const configExport = defineOperation({
  id: 'config.export',
  kind: 'query',
  description:
    'A versioned, shareable document of what differs from the defaults: all of it, some plugins or some keys. Secrets are never exported, only their secret:ALIAS references. Also a short share string for small profiles.',
  input: Schema.Struct({
    plugins: Schema.optionalKey(Schema.Array(Schema.String)),
    keys: Schema.optionalKey(Schema.Array(Schema.String)),
    /** Which file layers to export. Default: installation and project. */
    scopes: Schema.optionalKey(Schema.Array(Schema.Literals(['installation', 'project']))),
    /** Default true: the built-in switches, plugin directories and the plugin manager's installed list. */
    includePlugins: Schema.optionalKey(Schema.Boolean),
    /** Default false: only switches that differ from their default and non-built-in plugins, so share strings stay short. `true` lists every built-in and every `plugins.list` row. */
    full: Schema.optionalKey(Schema.Boolean),
    project: Schema.optionalKey(Schema.NullOr(Schema.String)),
  }),
  output: ExportResult,
  error: ReadErrors,
})

export const ImportChange = Schema.Struct({
  key: Schema.String,
  plugin: Schema.String,
  scope: ConfigScope,
  action: Schema.Literals(['set', 'unset', 'unchanged']),
  from: Schema.NullOr(Schema.Json),
  to: Schema.NullOr(Schema.Json),
  apply: ApplyMode,
})
export type ImportChange = typeof ImportChange.Type

export const UnknownPlugin = Schema.Struct({ id: Schema.String, keys: Schema.Array(Schema.String), hint: Schema.String })

export const ImportResult = Schema.Struct({
  applied: Schema.Boolean,
  mode: Schema.Literals(['merge', 'replace']),
  changes: Schema.Array(ImportChange),
  /** Plugins the document configures or lists as installed that this installation does not have, with how to install them. */
  unknownPlugins: Schema.Array(UnknownPlugin),
  /** Referenced secrets this installation cannot resolve yet. */
  missingSecrets: Schema.Array(Schema.String),
  restartRequired: Schema.Boolean,
  hint: Schema.String,
  live: Schema.NullOr(Applied),
})
export type ImportResult = typeof ImportResult.Type

export const configImport = defineOperation({
  id: 'config.import',
  kind: 'mutation',
  description:
    'Preview, then apply, a config export (document or share string). Without apply it changes nothing and returns the diff. `apply: true` needs `confirm: true` and runs only when the user asked. `merge` keeps local settings the document does not name; `replace` unsets them within the selected plugins.',
  input: Schema.Struct({
    document: Schema.optionalKey(Schema.Json),
    share: Schema.optionalKey(Schema.String),
    plugins: Schema.optionalKey(Schema.Array(Schema.String)),
    mode: Schema.optionalKey(Schema.Literals(['merge', 'replace'])),
    apply: Schema.optionalKey(Schema.Boolean),
    confirm: Schema.optionalKey(Schema.Boolean),
    project: Schema.optionalKey(Schema.NullOr(Schema.String)),
  }),
  output: ImportResult,
  error: Schema.Union([ConfigImportInvalid, ConfigConfirmationRequired, ConfigValueInvalid, ConfigStoreFailure, ConfigScopeRefused]),
})

export const WriteResult = Schema.Struct({
  scope: ConfigScope,
  location: Schema.String,
  changes: Schema.Array(ImportChange),
  restartRequired: Schema.Boolean,
  live: Schema.NullOr(Applied),
})
export type WriteResult = typeof WriteResult.Type

export const configWrite = defineOperation({
  id: 'config.write',
  kind: 'mutation',
  description:
    'Replace a whole scope file with a document after validating every key (the editor flow of `mao config edit`). Nothing is written when it is invalid. Run only when the user asked.',
  input: Schema.Struct({ document: Schema.Json, dryRun: Schema.optionalKey(Schema.Boolean), ...ScopeInput }),
  output: WriteResult,
  error: WriteErrors,
})

export const configLocation = defineOperation({
  id: 'config.location',
  kind: 'query',
  description: "Where a scope's settings are stored (a file path for the file store) and its current raw document.",
  input: Schema.Struct({ ...ScopeInput }),
  output: Schema.Struct({ scope: ConfigScope, location: Schema.String, document: Schema.Json }),
  error: Schema.Union([ConfigStoreFailure, ConfigScopeRefused]),
})

export const ConfigChange = Schema.Struct({ key: Schema.String, scope: ConfigScope, value: Schema.NullOr(Schema.Json) })
export type ConfigChange = typeof ConfigChange.Type

export const configChanges = defineOperation({
  id: 'config.changes',
  kind: 'subscription',
  description: 'Every setting this process writes (set, unset, import, write), as it is written: what a live view or a live-applying plugin follows.',
  input: Schema.Struct({}),
  output: ConfigChange,
})

export const operations = [
  configSchema,
  configGet,
  configSet,
  configUnset,
  configDiff,
  configSearch,
  configExport,
  configImport,
  configWrite,
  configLocation,
  configChanges,
]
