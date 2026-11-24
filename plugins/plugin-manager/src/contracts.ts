import { defineOperation } from '@maocode/kernel'
import { Schema } from 'effect'

/** Where a plugin comes from. Recorded in `plugins.lock.json` exactly as requested, so `plugins.update` can follow it. */
export const PluginSource = Schema.Union([
  Schema.TaggedStruct('Local', { path: Schema.String }),
  /** `ref` is a branch, tag or commit (default: the remote's default branch); `path` a subdirectory holding the plugin. */
  Schema.TaggedStruct('Git', { url: Schema.String, ref: Schema.optionalKey(Schema.String), path: Schema.optionalKey(Schema.String) }),
  /** Anything `npm pack` accepts: `name`, `name@1.2.x`, `@scope/name@latest`. */
  Schema.TaggedStruct('Npm', { spec: Schema.String }),
])
export type PluginSource = typeof PluginSource.Type

/** What a source resolved to when it was installed: the commit or version `plugins.sync` reinstalls. */
export const Resolved = Schema.Struct({
  commit: Schema.optionalKey(Schema.String),
  version: Schema.optionalKey(Schema.String),
})
export type Resolved = typeof Resolved.Type

export const LockEntry = Schema.Struct({
  source: PluginSource,
  resolved: Resolved,
  /** `sha256-<hex>` over every file's relative path and content (`.git` and `node_modules` excluded). */
  integrity: Schema.String,
  /** The plugin's manifest version at install time. */
  version: Schema.String,
  /** The entry module, relative to the content directory. */
  entry: Schema.String,
})
export type LockEntry = typeof LockEntry.Type

/** `<home>/plugins.lock.json`. */
export const Lockfile = Schema.Struct({
  lockfileVersion: Schema.Literal(1),
  plugins: Schema.Record(Schema.String, LockEntry),
})
export type Lockfile = typeof Lockfile.Type

export const PluginKind = Schema.Literals(['builtin', 'installed', 'hot'])
export type PluginKind = typeof PluginKind.Type

/**
 * `enabled`: configured on and serving. `disabled`: configured off. `failed`: configured on but not serving (see
 * `diagnostics`). `pending`: configured on, but this process does not load plugin files (`plugins.load: off`).
 */
export const PluginStatus = Schema.Literals(['enabled', 'disabled', 'failed', 'pending'])
export type PluginStatus = typeof PluginStatus.Type

export const ConfigScope = Schema.Literals(['installation', 'project'])
export type ConfigScope = typeof ConfigScope.Type

export const Requirement = Schema.Struct({
  kind: Schema.Literals(['plugin', 'operation']),
  id: Schema.String,
  /** What to run to satisfy it. */
  fix: Schema.String,
})
export type Requirement = typeof Requirement.Type

export const PluginSummary = Schema.Struct({
  id: Schema.String,
  name: Schema.String,
  description: Schema.String,
  kind: PluginKind,
  status: PluginStatus,
  version: Schema.NullOr(Schema.String),
  /** Built-in: `builtin`; installed: the source as requested; hot: the plugin file (`installation/greeter.plugin.ts`). */
  source: Schema.String,
  /** Operation ids the plugin serves in this generation (or declares, when it is not loaded). */
  exposes: Schema.Array(Schema.String),
  permissions: Schema.Array(Schema.String),
  /** Requirements that are not met right now. */
  missing: Schema.Array(Requirement),
  configurable: Schema.Boolean,
  /** Pending onboarding steps. */
  onboarding: Schema.Number,
  diagnostics: Schema.Array(Schema.String),
})
export type PluginSummary = typeof PluginSummary.Type

export const OnboardingStepStatus = Schema.Struct({
  plugin: Schema.String,
  id: Schema.String,
  title: Schema.String,
  status: Schema.Literals(['done', 'todo', 'unavailable']),
  optional: Schema.Boolean,
  hint: Schema.String,
  command: Schema.NullOr(Schema.String),
  action: Schema.NullOr(
    Schema.Struct({
      operation: Schema.String,
      input: Schema.Json,
      label: Schema.String,
      prompts: Schema.Array(
        Schema.Struct({ key: Schema.String, label: Schema.String, default: Schema.NullOr(Schema.String), choices: Schema.Array(Schema.String) }),
      ),
    }),
  ),
})
export type OnboardingStepStatus = typeof OnboardingStepStatus.Type

export const OnboardingReport = Schema.Struct({
  /** True when every required step is done. */
  complete: Schema.Boolean,
  steps: Schema.Array(OnboardingStepStatus),
})
export type OnboardingReport = typeof OnboardingReport.Type

export const ScopeSettings = Schema.Struct({ enabled: Schema.NullOr(Schema.Boolean), config: Schema.NullOr(Schema.Json) })

export const PluginDetail = Schema.Struct({
  ...PluginSummary.fields,
  /** The configuration the plugin runs with (`null`: its defaults). */
  config: Schema.NullOr(Schema.Json),
  /** JSON Schema 2020-12 of the config, for forms and `mao plugins configure`; `null` when the plugin takes none. */
  configSchema: Schema.NullOr(Schema.Json),
  /** What each config file says about this plugin; `project` is `null` without a (trusted) project. */
  settings: Schema.Struct({ installation: ScopeSettings, project: Schema.NullOr(ScopeSettings) }),
  requires: Schema.Array(Schema.String),
  lock: Schema.NullOr(LockEntry),
  steps: Schema.Array(OnboardingStepStatus),
})
export type PluginDetail = typeof PluginDetail.Type

export const GenerationChange = Schema.Struct({
  generation: Schema.Number,
  added: Schema.Array(Schema.String),
  removed: Schema.Array(Schema.String),
  changed: Schema.Array(Schema.String),
})
export type GenerationChange = typeof GenerationChange.Type

/** A file the operation wrote, so every channel can show what changed on disk. */
export const FileChange = Schema.Struct({ file: Schema.String, change: Schema.String })
export type FileChange = typeof FileChange.Type

export const ChangeResult = Schema.Struct({
  id: Schema.String,
  files: Schema.Array(FileChange),
  generation: GenerationChange,
})

export const ConfigIssue = Schema.Struct({ path: Schema.String, message: Schema.String })
export type ConfigIssue = typeof ConfigIssue.Type

export class PluginNotFound extends Schema.TaggedError<PluginNotFound>()('PluginNotFound', {
  id: Schema.String,
  message: Schema.String,
  hint: Schema.String,
}) {}

export class PluginRequirementsMissing extends Schema.TaggedError<PluginRequirementsMissing>()('PluginRequirementsMissing', {
  id: Schema.String,
  missing: Schema.Array(Requirement),
  message: Schema.String,
  hint: Schema.String,
}) {}

export class PluginConfigInvalid extends Schema.TaggedError<PluginConfigInvalid>()('PluginConfigInvalid', {
  id: Schema.String,
  issues: Schema.Array(ConfigIssue),
  message: Schema.String,
  hint: Schema.String,
}) {}

/** Fetching, reading or writing a plugin failed (network, git, npm, a bad manifest, a lockfile mismatch, a rejected generation). */
export class PluginOperationFailed extends Schema.TaggedError<PluginOperationFailed>()('PluginOperationFailed', {
  message: Schema.String,
  hint: Schema.String,
}) {}

export const PluginManagerError = Schema.Union([PluginNotFound, PluginRequirementsMissing, PluginConfigInvalid, PluginOperationFailed])
export type PluginManagerError = typeof PluginManagerError.Type

const Scope = { scope: Schema.optionalKey(ConfigScope) }

export const pluginsList = defineOperation({
  id: 'plugins.list',
  kind: 'query',
  description:
    'Every plugin: built-in, installed and hot, with status (enabled, disabled, failed, pending), version, source, the operations it exposes, unmet requirements and diagnostics. `query` filters by id, name or description.',
  input: Schema.Struct({ query: Schema.optionalKey(Schema.String) }),
  output: Schema.Array(PluginSummary),
  error: PluginManagerError,
})

export const pluginsInfo = defineOperation({
  id: 'plugins.info',
  kind: 'query',
  description: 'One plugin in detail: config and its JSON Schema, what each config file says, requirements, lock entry and onboarding steps.',
  input: Schema.Struct({ id: Schema.String }),
  output: PluginDetail,
  error: PluginManagerError,
})

export const InstallInput = Schema.Struct({
  /** A local directory, a git URL (`git+https://…`, `github:owner/repo`, a URL ending in `.git`; `#ref` selects a branch, tag or commit) or `npm:<spec>`. */
  source: Schema.NonEmptyString,
  /** A subdirectory of the source that holds the plugin. */
  path: Schema.optionalKey(Schema.String),
  /** Default true: enable it in the installation config and load it now. */
  enable: Schema.optionalKey(Schema.Boolean),
})

export const InstallResult = Schema.Struct({
  ...ChangeResult.fields,
  version: Schema.String,
  lock: LockEntry,
  /** Onboarding steps the plugin declares, evaluated after loading. */
  onboarding: Schema.Array(OnboardingStepStatus),
})
export type InstallResult = typeof InstallResult.Type

export const pluginsInstall = defineOperation({
  id: 'plugins.install',
  kind: 'mutation',
  description:
    'Install a plugin from a local directory, a git URL or an npm package into the installation plugin directory, record it in plugins.lock.json, enable it and load it live. Runs only when the user asked.',
  input: InstallInput,
  output: InstallResult,
  error: PluginManagerError,
})

export const pluginsUpdate = defineOperation({
  id: 'plugins.update',
  kind: 'mutation',
  description:
    'Fetch installed plugins again from their source (a branch moves, an npm range resolves anew) and load the new content. Runs only when the user asked.',
  input: Schema.Struct({ id: Schema.optionalKey(Schema.String) }),
  output: Schema.Array(Schema.Struct({ id: Schema.String, from: Schema.String, to: Schema.String, changed: Schema.Boolean })),
  error: PluginManagerError,
})

export const pluginsSync = defineOperation({
  id: 'plugins.sync',
  kind: 'mutation',
  description:
    'Make the installed plugins match plugins.lock.json: fetch each at its locked commit or version and verify its content hash. Use after copying a lockfile to another machine. Runs only when the user asked.',
  input: Schema.Struct({}),
  output: Schema.Array(Schema.Struct({ id: Schema.String, integrity: Schema.String, fetched: Schema.Boolean })),
  error: PluginManagerError,
})

export const pluginsRemove = defineOperation({
  id: 'plugins.remove',
  kind: 'mutation',
  description: 'Remove an installed plugin: its files, lock entry and settings. Destructive: requires confirm: true. Runs only when the user asked.',
  input: Schema.Struct({ id: Schema.String, confirm: Schema.Literal(true) }),
  output: ChangeResult,
  error: PluginManagerError,
})

export const pluginsEnable = defineOperation({
  id: 'plugins.enable',
  kind: 'mutation',
  description:
    'Enable a plugin in the installation (default) or project config and load it live. Fails with the missing requirements and how to fix them. Runs only when the user asked.',
  input: Schema.Struct({ id: Schema.String, ...Scope }),
  output: ChangeResult,
  error: PluginManagerError,
})

export const pluginsDisable = defineOperation({
  id: 'plugins.disable',
  kind: 'mutation',
  description: 'Disable a plugin in the installation (default) or project config and unload it live. Runs only when the user asked.',
  input: Schema.Struct({ id: Schema.String, ...Scope }),
  output: ChangeResult,
  error: PluginManagerError,
})

export const pluginsConfigure = defineOperation({
  id: 'plugins.configure',
  kind: 'mutation',
  description:
    "Validate a plugin's config against its Schema, write it to the installation (default) or project config and reload. Invalid config fails with each issue's path. `config: null` restores the defaults. Runs only when the user asked.",
  input: Schema.Struct({ id: Schema.String, config: Schema.NullOr(Schema.Json), ...Scope }),
  output: Schema.Struct({ ...ChangeResult.fields, config: Schema.NullOr(Schema.Json) }),
  error: PluginManagerError,
})

export const PackPlugin = Schema.Struct({
  id: Schema.String,
  /** Install from here when the plugin is not installed (and not a built-in). */
  source: Schema.optionalKey(Schema.String),
  path: Schema.optionalKey(Schema.String),
  /** Default true. */
  enabled: Schema.optionalKey(Schema.Boolean),
  config: Schema.optionalKey(Schema.Json),
})
export type PackPlugin = typeof PackPlugin.Type

/** A named list of plugins with config presets: installs, enables and configures them in one step. */
export const Pack = Schema.Struct({
  name: Schema.String.check(Schema.isPattern(/^[a-z0-9][a-z0-9._-]*$/)),
  description: Schema.String,
  plugins: Schema.Array(PackPlugin),
})
export type Pack = typeof Pack.Type

export const PackSummary = Schema.Struct({
  ...Pack.fields,
  origin: Schema.Literals(['builtin', 'installation']),
  /** Every plugin of the pack is enabled with the pack's config. */
  applied: Schema.Boolean,
})

export const packsList = defineOperation({
  id: 'packs.list',
  kind: 'query',
  description: 'Plugin packs: the built-in ones and those saved under <home>/packs, and whether each is applied.',
  input: Schema.Struct({}),
  output: Schema.Array(PackSummary),
  error: PluginManagerError,
})

export const packsInstall = defineOperation({
  id: 'packs.install',
  kind: 'mutation',
  description:
    'Install a pack by name (or a pack document): install missing plugins, enable them and apply the config presets, in one reload. Overwrites the config of the plugins it lists: requires confirm: true. Runs only when the user asked.',
  input: Schema.Struct({ name: Schema.optionalKey(Schema.String), pack: Schema.optionalKey(Pack), ...Scope, confirm: Schema.Literal(true) }),
  output: Schema.Struct({
    pack: Schema.String,
    installed: Schema.Array(Schema.String),
    enabled: Schema.Array(Schema.String),
    configured: Schema.Array(Schema.String),
    files: Schema.Array(FileChange),
    generation: GenerationChange,
  }),
  error: PluginManagerError,
})

export const packsExport = defineOperation({
  id: 'packs.export',
  kind: 'query',
  description:
    'The current setup as a pack document: enabled plugins (all, or `plugins`), installed ones with their source, and every non-default config. Share it, or save it under <home>/packs/<name>.json.',
  input: Schema.Struct({ name: Schema.String, description: Schema.optionalKey(Schema.String), plugins: Schema.optionalKey(Schema.Array(Schema.String)) }),
  output: Pack,
  error: PluginManagerError,
})

export const onboardingStatus = defineOperation({
  id: 'onboarding.status',
  kind: 'query',
  description:
    "What setup is still missing (a model account, trust for this project, a first thread…) and each enabled plugin's onboarding steps, each with its check result, a hint and the operation that fixes it. `plugin` limits it to one plugin.",
  input: Schema.Struct({ plugin: Schema.optionalKey(Schema.String) }),
  output: OnboardingReport,
  error: PluginManagerError,
})

export const operations = [
  pluginsList,
  pluginsInfo,
  pluginsInstall,
  pluginsUpdate,
  pluginsSync,
  pluginsRemove,
  pluginsEnable,
  pluginsDisable,
  pluginsConfigure,
  packsList,
  packsInstall,
  packsExport,
  onboardingStatus,
] as const
