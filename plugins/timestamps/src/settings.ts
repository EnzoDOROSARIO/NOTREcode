import { Schema } from 'effect'

/** How a row's time reads: `absolute` ("21:40", "Yesterday 21:40"), `relative` ("5m ago"), or `off` (no time drawn). */
const TimestampStyle = Schema.Literals(['absolute', 'relative', 'off'])

/** The plugin configuration (`plugins.builtin.timestamps.config`), schema-only so the runtime reads it without loading the plugin. */
export const TimestampsOptions = Schema.Struct({
  show: Schema.optionalKey(TimestampStyle).annotate({
    description:
      'How each message, tool call and turn card shows its time: `absolute` (21:40, Yesterday 21:40), `relative` (5m ago) or `off`. The full date is in the tooltip either way. Default absolute.',
  }),
})
export type TimestampsOptions = typeof TimestampsOptions.Type
