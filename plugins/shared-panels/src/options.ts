import { PanelLimits } from '@notrecode/runtime-contracts/shared-panels'
import { Schema } from 'effect'

/** The plugin configuration (`plugins.builtin.shared-panels.config`), schema-only so a boot with it off pays nothing. */
export const SharedPanelsOptions = Schema.Struct({
  ceiling: Schema.optionalKey(
    Schema.Struct({
      keys: Schema.optionalKey(PanelLimits.fields.keys),
      valueBytes: Schema.optionalKey(PanelLimits.fields.valueBytes),
      totalBytes: Schema.optionalKey(PanelLimits.fields.totalBytes),
    }),
  ).annotate({
    description:
      'The most one shared panel may keep, whatever the plugin that owns it asks for. Default 5,000 keys, 64,000 bytes a value and 8,000,000 bytes a panel.',
  }),
  agentHears: Schema.optionalKey(Schema.Literals(['thread', 'off'])).annotate({
    description:
      'What an agent hears of shared panels at its next step: `thread` (the default), a short notice naming the keys somebody else changed in a panel of its thread and who, never a value; `off`, nothing, and it reads them with sharedPanels.get when it wants. Its own changes are never told.',
  }),
})
export type SharedPanelsOptions = typeof SharedPanelsOptions.Type
