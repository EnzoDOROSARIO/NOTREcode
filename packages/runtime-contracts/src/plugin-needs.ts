import { Schema } from 'effect'

/**
 * Another plugin an error depends on, as data next to its words: the plugin to turn on and, when it needs one, the
 * setting to fill. A client draws a one-click Enable (and Set up… for the setting) from it instead of asking the reader
 * to copy `notre plugins enable <id>` out of the hint.
 */
export const PluginNeed = Schema.Struct({
  plugin: Schema.NonEmptyString.annotate({ description: 'The plugin id, as `notre plugins list` prints it.' }),
  setting: Schema.optionalKey(Schema.NonEmptyString.annotate({ description: 'The setting it still needs once on (`relay.url`).' })),
})
export type PluginNeed = typeof PluginNeed.Type

/** The field an error carries its needs in; optional, so an error without one still decodes. */
export const PluginNeeds = Schema.Array(PluginNeed)
