import { Schema } from 'effect'

/**
 * The runtime Schemas plugin contracts reference, with nothing else: `@maocode/runtime/schemas` keeps a browser bundle
 * that imports `@maocode/config/contracts` from pulling the runtime (server, builtins, every plugin).
 */

/** A store could not read or write a document. `malformed`: it holds something that is not one JSON object. */
export class ConfigStoreFailure extends Schema.TaggedError<ConfigStoreFailure>()('ConfigStoreFailure', {
  location: Schema.String,
  message: Schema.String,
  hint: Schema.String,
  reason: Schema.optionalKey(Schema.Literals(['unreadable', 'malformed', 'unwritable'])),
}) {}

/** A changed setting the running process keeps until it restarts, with why and what to do. */
export const PendingRestart = Schema.Struct({ key: Schema.String, reason: Schema.String, hint: Schema.String })
export type PendingRestart = typeof PendingRestart.Type

/** Where a plugin declares it runs. Only `local` has a loader today (plans/14 K6); the rest is recorded and shown. */
export const PluginPlacement = Schema.Literals(['local', 'worker', 'remote'])
export type PluginPlacement = typeof PluginPlacement.Type

export { SettingApply } from './settings.ts'
export { deprecatedSetting, SettingDeprecation, settingDeprecationKey, settingUnitKey } from './settings.ts'
