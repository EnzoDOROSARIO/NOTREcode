import { Schema } from 'effect'
import { makePanelChannels } from '../effect-ui/panel-channel.ts'

/**
 * What Settings' section list draws, as the shell publishes it on every draw (`settings-sections-body.ts`): the shell
 * keeps the filter, the focused row and the phone's push, because its commands (`settings.open`) and the address bar act
 * on them, and it draws the shown section's panel itself; the island (`settings-sections-component.ts`) draws the list.
 */
export const SettingsSectionsFacts = Schema.Struct({
  groups: Schema.Array(
    Schema.Struct({
      title: Schema.String,
      sections: Schema.Array(Schema.Struct({ value: Schema.String, label: Schema.String, index: Schema.Number })),
    }),
  ),
  /** The list is long enough to be worth a filter box. */
  filter: Schema.Boolean,
  query: Schema.String,
  /** The roving tab stop and the Enter target. */
  focused: Schema.String,
  /** The section whose panel is shown. */
  selected: Schema.String,
  activeLabel: Schema.String,
  phone: Schema.Boolean,
  /** A phone pushed past the list into the shown section's panel. */
  pushed: Schema.Boolean,
})
export type SettingsSectionsFacts = typeof SettingsSectionsFacts.Type

const emptyFacts: SettingsSectionsFacts = { groups: [], filter: false, query: '', focused: '', selected: '', activeLabel: '', phone: false, pushed: false }

const sameFacts = (left: SettingsSectionsFacts, right: SettingsSectionsFacts): boolean => JSON.stringify(left) === JSON.stringify(right)

/** One list per page: the dialog and the Settings tab draw the same Bundle's state. */
export const settingsSectionsFacts = makePanelChannels({ empty: emptyFacts, same: sameFacts }).of('settings')
