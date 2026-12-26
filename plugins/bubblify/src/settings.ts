import { Schema } from 'effect'

/**
 * The plugin configuration (`plugins.builtin.bubblify.config`). `phoneChip` keeps the project chip at the top of the
 * phone screen (`shell.phone-lead`); turn it off where another place already chooses projects on a phone.
 */
export const BubblifyOptions = Schema.Struct({
  phoneChip: Schema.optionalKey(Schema.Boolean).annotate({
    description: 'Show the project chip at the top of the phone screen; turn off when another place chooses projects on a phone. Default true.',
    default: true,
  }),
})
export type BubblifyOptions = typeof BubblifyOptions.Type
