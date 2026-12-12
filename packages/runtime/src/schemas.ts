import { Schema } from 'effect'

/**
 * The runtime Schemas plugin contracts reference, with nothing else: `@notrecode/runtime/schemas` keeps a browser bundle
 * that imports `@notrecode/config/contracts` from pulling the runtime (server, builtins, every plugin).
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
export { settingFallbackKey, settingKindKey, settingRequiresKey, settingSourceKey, settingUnitKey } from './settings.ts'

/** A screenshot file inside the plugin's package: a relative path to a PNG, WebP or JPEG, never `..` or absolute. */
const ScreenshotFile = Schema.String.check(
  Schema.isPattern(/^(?!.*(?:^|\/)\.\.?(?:\/|$))[a-zA-Z0-9_-][a-zA-Z0-9_./-]*\.(?:png|webp|jpe?g)$/u, {
    message: 'a screenshot is a relative image path inside the plugin package (artifacts/name-desktop-1.png), never ../ or absolute',
  }),
)

/** One screenshot the Plugins page shows, in declared order, served by `plugins.asset`. */
export const PluginScreenshot = Schema.Struct({
  file: ScreenshotFile,
  caption: Schema.NonEmptyString,
  surface: Schema.Literals(['desktop', 'phone']),
})
export type PluginScreenshot = typeof PluginScreenshot.Type
