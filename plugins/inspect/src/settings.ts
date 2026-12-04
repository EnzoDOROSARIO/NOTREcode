import { Schema } from 'effect'

/** The plugin configuration (`plugins.builtin.inspect.config`), schema-only so the runtime reads it without loading the plugin. */
export const InspectOptions = Schema.Struct({
  outlines: Schema.optionalKey(Schema.Boolean).annotate({
    description:
      "Inspect mode: a thin outline around every item of the page's regions, and a long press opens its card on a phone. Alt+click opens the card whether it is on or not. Default false.",
  }),
})
export type InspectOptions = typeof InspectOptions.Type
