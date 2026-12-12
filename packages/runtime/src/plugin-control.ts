import type { GenerationInfo } from '@notrecode/kernel'
import type { PluginApiShimFailed } from '@notrecode/plugin-host'
import { Context, type Effect, Schema } from 'effect'
import type { FileSystem, Path } from 'effect'
import type { BuiltinPlugin } from './builtins.ts'
import type { NotrecodeConfig } from './config.ts'

export class PluginApplyFailed extends Schema.TaggedError<PluginApplyFailed>()('PluginApplyFailed', {
  message: Schema.String,
  hint: Schema.String,
}) {}

export interface ActivePlugins {
  /** Built-in ids serving now, in load order. */
  readonly builtin: ReadonlyArray<string>
  /** Built-in id → the plugin ids it loaded. */
  readonly members: Readonly<Record<string, ReadonlyArray<string>>>
  /** Built-in id → operation ids declared by its serving plugins. Only the CLI manifest needs this index. */
  readonly definitions: () => Readonly<Record<string, ReadonlyArray<string>>>
  /** Installed plugin ids whose directory is a plugin source now. */
  readonly installed: ReadonlyArray<string>
  /** Plugins the entry point and the runtime add on their own (not built-ins, not plugin files). */
  readonly base: ReadonlyArray<string>
  /** Whether this process loads plugin files at all (`plugins.load` is not `off`). */
  readonly hosting: boolean
  /** Built-in id → why its probation turned it off again and how to bring it back (`builtin-probation.ts`). */
  readonly reverted: Readonly<Record<string, string>>
}

/**
 * How the plugin manager reaches the composition root without owning it: the built-in catalog, where the config files
 * are, the configuration on disk, and `apply`, which turns the files into a new generation (make-before-break).
 */
export interface PluginControlShape {
  /** Every built-in this runtime can load, enabled or not. */
  readonly catalog: ReadonlyArray<BuiltinPlugin>
  readonly home: string
  readonly project: string | null
  readonly files: { readonly installation: string; readonly project: string | null }
  /** Whether the project's `.notrecode/` may load (true without a project). */
  readonly projectTrusted: Effect.Effect<boolean>
  /** The effective configuration as the files say now (the project file only while trusted). */
  readonly read: Effect.Effect<NotrecodeConfig, PluginApplyFailed>
  readonly active: Effect.Effect<ActivePlugins>
  /** `plugins.installed.<id>.config` as of the last boot or apply: how an installed plugin's setup reads its settings. */
  readonly settingsOf: (id: string) => Effect.Effect<Schema.Json | undefined>
  /**
   * Makes one plugin source directory able to import the public API in this process: registers the modules this runtime
   * runs and writes the `node_modules` shims beside the plugin. The host does it before a plugin file loads; anything else
   * that imports an installed entry out of band (a Schema read, a conformance check) must do the same first.
   */
  readonly prepareSource: (directory: string) => Effect.Effect<void, PluginApiShimFailed, FileSystem.FileSystem | Path.Path>
  /** Re-reads both files, resolves the built-ins and installed plugin sources, and swaps one generation. */
  readonly apply: Effect.Effect<GenerationInfo, PluginApplyFailed>
}

export class PluginControl extends Context.Service<PluginControl, PluginControlShape>()('notrecode/runtime/PluginControl') {}
