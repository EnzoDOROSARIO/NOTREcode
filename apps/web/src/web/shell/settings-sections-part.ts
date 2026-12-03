import { Command, Component, UiSchema, type View } from '@effect/ui'
import type { Html } from '@effect/ui/html'
import { resolveSlot } from '@maocode/docklayout/order'
import { Effect, Schema } from 'effect'
import { css } from '../design/css.ts'
import { islands } from '../effect-ui/islands.ts'
import { SettingsGroups } from '../settings-groups.ts'
import { PageUrl } from '../url-state.ts'
import { settingsSectionsFacts } from '../views/settings-sections-facts.ts'
import { type ShellRegistry, shellSlots } from './shell-layout.ts'

/**
 * Settings' sections as one vertical list, a part of the Effect UI shell (`views/settings-sections-body.ts` on Foldkit):
 * the shell keeps the filter, the focused row and the phone's push, because its commands and the address bar act on
 * them; the list itself is `settings-sections-component.ts`, a child that reads them from its facts channel. The shell
 * draws the shown section's panel.
 */
export const SettingsSectionsModel = Schema.Struct({
  query: Schema.String,
  /** The section the arrows moved to (`''` follows the shown one): the roving tabindex and the Enter target. */
  focused: Schema.String,
  /** A phone pushed past the list into the shown section's panel; a wide screen always draws both. */
  pushed: Schema.Boolean,
})
export type SettingsSectionsModel = typeof SettingsSectionsModel.Type

export const SettingsSectionsMessage = UiSchema.TaggedEnum({
  Filtered: { value: Schema.String },
  /** The address bar moved (Back or Forward): this filter is the one it names now. */
  UrlState: { value: Schema.String },
  Focused: { value: Schema.String },
  Opened: { value: Schema.String, push: Schema.Boolean },
  Back: {},
  FocusSet: {},
})
export type SettingsSectionsMessage = typeof SettingsSectionsMessage.Type

const SettingsSectionsChild = Component.lazy('SettingsSections', () =>
  import('../views/settings-sections-component.ts').then(module => module.SettingsSections),
)

const FocusPanel = Command.make('FocusSettingsPanel', { args: {} }, () =>
  Effect.sync(() => {
    const element = document.querySelector('#settings-section-panel')
    if (element instanceof HTMLElement) element.focus()
    return SettingsSectionsMessage.FocusSet()
  }),
)

const WriteFilter = Command.make('WriteSettingsFilter', { args: { value: Schema.String } }, ({ value }) =>
  Effect.sync(() => PageUrl.write({ settingsQ: value.trim() === '' ? null : value })).pipe(Effect.as(Component.noop)),
)

interface SettingsSectionsStep {
  readonly model: SettingsSectionsModel
  readonly commands: ReadonlyArray<Command.Command<SettingsSectionsMessage | Component.Noop>>
  /** The section whose panel the user opened: the shell shows it. */
  readonly selected?: string
}

const init = (): SettingsSectionsModel => ({ query: PageUrl.read().settingsQ, focused: '', pushed: false })

const update = (model: SettingsSectionsModel, message: SettingsSectionsMessage): SettingsSectionsStep => {
  switch (message._tag) {
    case 'Filtered':
      return { model: { ...model, query: message.value }, commands: [WriteFilter.make({ value: message.value })] }
    case 'UrlState':
      return { model: { ...model, query: message.value }, commands: [] }
    case 'Focused':
      return { model: { ...model, focused: message.value }, commands: [] }
    case 'Opened':
      return {
        model: { ...model, focused: message.value, pushed: model.pushed || message.push },
        commands: message.push ? [FocusPanel.make({})] : [],
        selected: message.value,
      }
    case 'Back':
      return { model: { ...model, pushed: false }, commands: [] }
    case 'FocusSet':
      return { model, commands: [] }
  }
}

type Section = { readonly value: string; readonly label: string }

/** The shell's own sections, in the order they are offered; one per registered Settings island and plugin section follow. */
const sections = (registry: ShellRegistry): ReadonlyArray<Section> => [
  { value: 'general', label: 'General' },
  { value: 'plugins', label: 'Plugins' },
  { value: 'usage', label: 'Usage' },
  { value: 'traces', label: 'Traces' },
  { value: 'budgets', label: 'Budgets' },
  { value: 'profile', label: 'Profile' },
  { value: 'accounts', label: 'Accounts' },
  { value: 'harnesses', label: 'Harnesses' },
  ...islands.filter(entry => entry.place === 'settings').map(entry => ({ value: `island:${entry.id}`, label: entry.label })),
  ...resolveSlot(registry.slotItems(shellSlots.settings)).ordered.map(item => ({ value: `plugin:${item.id}`, label: item.title ?? item.id })),
]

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
  // The list scrolls inside the column, so the host passes the column's height on; a phone's pushed panel is taller
  // than the screen, so the Back row above it keeps its height instead of shrinking under it.
  host: css.class({ display: 'flex', flexDirection: 'column', minWidth: 0, minHeight: 0, '&[data-pushed="true"]': { flexShrink: 0 } }),
  /** A view drawn on the shared panel page loses its inset and its title here: the section list names it already. */
  panel: css.class({
    minWidth: 0,
    minHeight: 0,
    overflowY: 'auto',
    paddingInline: 0.5,
    phone: { padding: 0 },
    '& [data-panel-page]': { padding: 0, maxWidth: 'none' },
    '& [data-panel-header]': { display: 'none' },
  }),
}

interface SettingsSectionsInputs<M, R> {
  readonly selected: string
  readonly phone: boolean
  readonly registry: ShellRegistry
  /** The shown section's panel. */
  readonly draw: (value: string) => View.Content<M, R>
  readonly wrap: (message: SettingsSectionsMessage) => M
}

/** The list's host and the shown section's panel; the host keeps one key so a push or a Back never remounts the list. */
const view = <M, R>(h: Html.H<M>, model: SettingsSectionsModel, inputs: SettingsSectionsInputs<M, R>) => {
  const all = sections(inputs.registry)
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
  const host = h.div
    .key('settings-sections-island')
    .attr('id', 'settings-sections-island')
    .class(styles.host)
    .attr('data-pushed', String(inputs.phone && model.pushed))
    .children(
      SettingsSectionsChild(h, {
        key: 'settings-sections',
        onEmit: event => {
          switch (event._tag) {
            case 'Filtered':
              return inputs.wrap(SettingsSectionsMessage.Filtered({ value: event.value }))
            case 'Focused':
              return inputs.wrap(SettingsSectionsMessage.Focused({ value: event.value }))
            case 'Opened':
              return inputs.wrap(SettingsSectionsMessage.Opened({ value: event.value, push: event.push }))
            case 'Back':
              return inputs.wrap(SettingsSectionsMessage.Back())
          }
        },
      }),
    )
  const panel =
    active === undefined
      ? h.div.key('settings-section-panel').attr('id', 'settings-section-panel').attr('role', 'tabpanel').attr('tabindex', '-1').class(styles.panel)
      : h.div
          .key('settings-section-panel')
          .attr('id', 'settings-section-panel')
          .attr('role', 'tabpanel')
          .attr('aria-label', active.label)
          .attr('tabindex', '-1')
          .class(styles.panel)
          .attr('data-settings-section-panel', active.value)
          .children(inputs.draw(active.value))
  // A phone pushes the panel past the full-screen list, with Back; a wide dialog draws both columns.
  if (inputs.phone && !model.pushed) return h.div.class(styles.layout).children(host)
  return h.div.class(styles.layout).children(host, panel)
}

export class SettingsSectionsPart {
  static readonly init = init
  static readonly update = update
  static readonly view = view
}
