import { orderContributions } from '@maocode/docklayout'
import { Effect } from 'effect'
import { Command, type Update } from 'foldkit'
import * as Dom from 'foldkit/dom'
import type { HtmlBuilder } from 'foldkit/html'
import { defineView } from 'foldkit/submodel'
import type { Bundle } from 'foldkit-bundle'
import { css } from '../design/css.ts'
import { islandMount } from '../effect-ui/island.ts'
import { islands } from '../effect-ui/islands.ts'
import { registry } from '../layout.ts'
import { SettingsGroups } from '../settings-groups.ts'
import { PageUrl } from '../url-state.ts'
import { settingsSectionsFacts } from './settings-sections-facts.ts'
import { Message, type Model, type SettingsSectionsInputs, type SettingsSectionsOut } from './settings-sections.ts'

/** The list itself is an Effect UI island (`settings-sections-component.ts`): its choices are this view's messages. */
const SettingsSectionsIsland = islandMount('SettingsSectionsIsland', {
  messages: [Message.Filtered, Message.Focused, Message.Opened, Message.Back],
  load: () => import('./settings-sections-component.ts').then(module => ({ component: module.SettingsSections, events: module.SettingsSectionsEvents })),
  toMessage: event => {
    if (event._tag === 'Filtered') return Message.Filtered({ value: event.value })
    if (event._tag === 'Focused') return Message.Focused({ value: event.value })
    if (event._tag === 'Opened') return Message.Opened({ value: event.value, push: event.push })
    return Message.Back()
  },
})

const FocusPanel = Command.define('FocusSettingsPanel', {
  args: {},
  messages: [Message.FocusSet],
  execute: () =>
    Dom.focus('#settings-section-panel').pipe(
      Effect.as(Message.FocusSet()),
      Effect.orElseSucceed(() => Message.FocusSet()),
    ),
})

/** A section of the list: the shell draws its panel from `value`. */
type Section = { readonly value: string; readonly label: string }

/** The shell's own sections, in the order they are offered; one per registered Settings island and plugin section follow. */
const sections = (): ReadonlyArray<Section> => [
  { value: 'general', label: 'General' },
  { value: 'plugins', label: 'Plugins' },
  { value: 'usage', label: 'Usage' },
  { value: 'traces', label: 'Traces' },
  { value: 'budgets', label: 'Budgets' },
  { value: 'profile', label: 'Profile' },
  { value: 'accounts', label: 'Accounts' },
  { value: 'harnesses', label: 'Harnesses' },
  ...islands.filter(entry => entry.place === 'settings').map(entry => ({ value: `island:${entry.id}`, label: entry.label })),
  ...orderContributions(registry.slotItems('settings.sections')).ordered.map(item => ({ value: `plugin:${item.id}`, label: item.title ?? item.id })),
]

const update = (model: Model, message: Message) =>
  Message.match<Update.ReturnWithOutMessage<Model, Message, SettingsSectionsOut, never>>(message, {
    Filtered: ({ value }) => {
      PageUrl.write({ settingsQ: value.trim() === '' ? null : value })
      return { model: { ...model, query: value } }
    },
    UrlState: ({ value }) => ({ model: { ...model, query: value } }),
    Focused: ({ value }) => ({ model: { ...model, focused: value } }),
    Opened: ({ value, push }) => {
      const step = {
        model: { ...model, focused: value, pushed: model.pushed || push },
        outMessage: { _tag: 'SelectedSection' as const, value },
      }
      return push ? { ...step, commands: [FocusPanel({})] } : step
    },
    Back: () => ({ model: { ...model, pushed: false } }),
    FocusSet: () => ({ model }),
  })

const styles = {
  // A wide dialog puts the list beside the shown section; a phone shows one of the two at a time.
  layout: css.class({
    display: 'grid',
    gridTemplateColumns: '220px minmax(0, 1fr)',
    gridTemplateRows: 'minmax(0, 1fr)',
    gap: 2,
    flex: '1 1 auto',
    minHeight: 0,
    phone: { display: 'flex', flexDirection: 'column', gap: 0, overflow: 'hidden' },
  }),
  // The island's list scrolls inside the column, so the host passes the column's height on.
  // A phone's pushed panel is taller than the screen: the Back row above it keeps its height instead of shrinking under it.
  host: css.class({ display: 'flex', flexDirection: 'column', minWidth: 0, minHeight: 0, '&[data-pushed="true"]': { flexShrink: 0 } }),
  panel: css.class({ minWidth: 0, minHeight: 0, overflowY: 'auto', paddingInline: 0.5, phone: { padding: 0 } }),
}

/**
 * The list's host and the shown section's panel. The list's facts are published here, where the shell knows them,
 * because an island's props are fixed at mount; the host keeps one key so a push or a Back never remounts it.
 */
const view = defineView<Model, Message, SettingsSectionsInputs>((model, inputs, h: HtmlBuilder<Message>) => {
  const all = sections()
  const grouped = SettingsGroups.filter(SettingsGroups.group(all), { query: model.query, selected: inputs.selected })
  const flat = grouped.flatMap(group => group.sections)
  const active = flat.find(section => section.value === inputs.selected) ?? flat[0]
  const focused = flat.some(section => section.value === model.focused) ? model.focused : (active?.value ?? '')
  settingsSectionsFacts.publish({
    groups: grouped.map(group => ({
      title: group.title,
      sections: group.sections.map(section => ({ value: section.value, label: section.label, index: flat.indexOf(section) })),
    })),
    filter: SettingsGroups.filterNeeded(all.length),
    query: model.query,
    focused,
    selected: active?.value ?? '',
    activeLabel: active?.label ?? '',
    phone: inputs.phone,
    pushed: model.pushed,
  })
  const host = h.keyed('div')(
    'settings-sections-island',
    [
      h.Id('settings-sections-island'),
      h.Class(styles.host),
      h.DataAttribute('pushed', String(inputs.phone && model.pushed)),
      h.OnMount(SettingsSectionsIsland({})),
    ],
    [],
  )
  const panel =
    active === undefined
      ? h.div([h.Id('settings-section-panel'), h.Role('tabpanel'), h.Tabindex(-1), h.Class(styles.panel)], [])
      : h.div(
          [
            h.Id('settings-section-panel'),
            h.Role('tabpanel'),
            h.AriaLabel(active.label),
            h.Tabindex(-1),
            h.Class(styles.panel),
            h.DataAttribute('settings-section-panel', active.value),
          ],
          [inputs.draw(active.value)],
        )
  // A phone pushes the panel past the full-screen list, with Back; a wide dialog draws both columns.
  if (inputs.phone && !model.pushed) return h.div([h.Class(styles.layout)], [host])
  return h.div([h.Class(styles.layout)], [host, panel])
})

export const body: Bundle.Body<Model, Message, void, SettingsSectionsOut, never, SettingsSectionsInputs> = { update, view }
