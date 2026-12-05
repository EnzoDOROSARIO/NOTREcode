import { Schema } from 'effect'

/** The plugin configuration (`plugins.builtin.inspect.config`), schema-only so the runtime reads it without loading the plugin. */
export const InspectOptions = Schema.Struct({
  outlines: Schema.optionalKey(Schema.Boolean).annotate({
    description:
      'Inspect mode: the page item under the pointer is outlined with its plugin and slot, and a click or tap pins it in the Inspect panel. Alt+click pins whether it is on or not. Default false.',
  }),
})
export type InspectOptions = typeof InspectOptions.Type
