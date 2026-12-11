import { Schema } from 'effect'
import { makePanelChannels } from '../effect-ui/panel-channel.ts'
import { pickerInitial, PickerState } from './picker.ts'

/**
 * What the shell tells its agent and model picker (`picker-component.ts`) on every draw: the picker's state, which the
 * shell keeps because the composer's chip, the page's commands and the ui-control snapshot read it, and the agent and
 * model and the effort the current thread runs with, which the panel marks.
 */
export const PickerFacts = Schema.Struct({
  picker: PickerState,
  selectedAgent: Schema.String,
  selectedModel: Schema.String,
  selectedEffort: Schema.String,
  selectedAccount: Schema.optionalKey(Schema.String),
})
export type PickerFacts = typeof PickerFacts.Type

const sameFacts = (left: PickerFacts, right: PickerFacts): boolean =>
  left.picker === right.picker &&
  left.selectedAgent === right.selectedAgent &&
  left.selectedModel === right.selectedModel &&
  left.selectedEffort === right.selectedEffort &&
  left.selectedAccount === right.selectedAccount

/** The page has one picker: its channel. */
export const pickerChannel = makePanelChannels<PickerFacts>({
  empty: { picker: pickerInitial, selectedAgent: '', selectedModel: '', selectedEffort: '' },
  same: sameFacts,
}).of('picker')
