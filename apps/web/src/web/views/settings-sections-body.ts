import { orderContributions } from '@maocode/docklayout'
import { Effect, Option, Schema } from 'effect'
import { Command, type Update } from 'foldkit'
import * as Dom from 'foldkit/dom'
import type { HtmlBuilder } from 'foldkit/html'
import { defineView } from 'foldkit/submodel'
import type { Bundle } from 'foldkit-bundle'
import { css } from '../design/css.ts'
import { PageUrl } from '../url-state.ts'
import { islands } from '../effect-ui/islands.ts'
import { icon } from '../icons.ts'
import { registry } from '../layout.ts'
import { SettingsGroups, type SettingsSectionGroupOf } from '../settings-groups.ts'
import { Message, type Model, type SettingsSectionsInputs, type SettingsSectionsOut } from './settings-sections.ts'

/** The focused row after an arrow, Home or End: the list wraps, as a vertical tablist does. */
const targetIndex = (length: number, index: number, key: string): number => {
  if (key === 'ArrowDown') return (index + 1) % length
  if (key === 'ArrowUp') return (index - 1 + length) % length
  if (key === 'Home') return 0
  if (key === 'End') return length - 1
  return index
}

const FocusSection = Command.define('FocusSettingsSection', {
  args: { index: Schema.Number },
  messages: [Message.FocusSet],
  execute: ({ index }: { readonly index: number }) =>
    Dom.focus(`#settings-section-${index}`).pipe(
      Effect.as(Message.FocusSet()),
      Effect.orElseSucceed(() => Message.FocusSet()),
    ),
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

/** Back returns the focus to the row that opened the panel (or to the filter when nothing was opened yet). */
const FocusSelected = Command.define('FocusSettingsSectionBack', {
  args: { value: Schema.String },
  messages: [Message.FocusSet],
  execute: ({ value }: { readonly value: string }) =>
    Dom.focus(value === '' ? '#settings-filter' : `[data-settings-section="${value}"]`).pipe(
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
    Focused: ({ index, value }) => ({ model: { ...model, focused: value }, commands: [FocusSection({ index })] }),
    Opened: ({ value, push }) => {
      const step = {
        model: { ...model, focused: value, pushed: model.pushed || push },
        outMessage: { _tag: 'SelectedSection' as const, value },
      }
      return push ? { ...step, commands: [FocusPanel({})] } : step
    },
    Back: () => ({ model: { ...model, pushed: false }, commands: [FocusSelected({ value: model.focused })] }),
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
  nav: css.class({
    display: 'flex',
    flexDirection: 'column',
    gap: 1,
    minHeight: 0,
    overflowY: 'auto',
    paddingRight: 1,
    phone: { paddingRight: 0, paddingBottom: 2 },
  }),
  filter: css.class({
    width: '100%',
    minWidth: 0,
    height: '32px',
    paddingInline: 1,
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: 'border-strong',
    borderRadius: 'md',
    backgroundColor: 'bg-raised',
    color: 'fg',
    font: 'inherit',
    fontSize: 'sm',
    '&::placeholder': { color: 'fg-subtle' },
    phone: { height: '44px', fontSize: 'base' },
  }),
  tablist: css.class({ display: 'flex', flexDirection: 'column', gap: 1, minHeight: 0 }),
  group: css.class({ display: 'flex', flexDirection: 'column', gap: 0.25 }),
  groupTitle: css.class({ margin: 0, paddingInline: 1.5, paddingBlock: 0.5, color: 'fg-subtle', fontSize: 'xs', fontWeight: 'medium' }),
  section: css.class({
    display: 'flex',
    alignItems: 'center',
    width: '100%',
    minHeight: '36px',
    paddingInline: 1.5,
    borderWidth: 0,
    borderRadius: 'md',
    backgroundColor: 'transparent',
    color: 'fg-muted',
    font: 'inherit',
    fontSize: 'sm',
    textAlign: 'left',
    cursor: 'pointer',
    _hover: { backgroundColor: 'bg-hover', color: 'fg' },
    '&[aria-selected="true"]': { backgroundColor: 'bg-active', color: 'fg' },
    phone: { minHeight: '44px', fontSize: 'base' },
  }),
  panel: css.class({ minWidth: 0, minHeight: 0, overflowY: 'auto', paddingInline: 0.5, phone: { padding: 0 } }),
  phoneHead: css.class({ display: 'flex', flex: '0 0 auto', alignItems: 'center', gap: 1, paddingBottom: 1 }),
  back: css.class({
    display: 'inline-flex',
    alignItems: 'center',
    gap: 0.5,
    minHeight: '44px',
    minWidth: '44px',
    paddingInline: 1,
    borderWidth: 0,
    borderRadius: 'md',
    backgroundColor: 'transparent',
    color: 'fg-muted',
    font: 'inherit',
    fontSize: 'md',
    cursor: 'pointer',
    _hover: { backgroundColor: 'bg-hover', color: 'fg' },
  }),
  backIcon: css.class({ display: 'inline-flex', transform: 'rotate(180deg)' }),
  phoneTitle: css.class({ minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', fontSize: 'md', fontWeight: 'semibold' }),
}

/** The list: one tablist, grouped, its rows the roving-focus targets (the shown one is the tab stop). */
const list = (
  groups: ReadonlyArray<SettingsSectionGroupOf<Section>>,
  options: { readonly focused: string; readonly selected: string; readonly phone: boolean; readonly flat: ReadonlyArray<{ value: string; label: string }> },
  h: HtmlBuilder<Message>,
) =>
  h.div(
    [h.Role('tablist'), h.AriaLabel('Settings sections'), h.AriaOrientation('vertical'), h.Class(styles.tablist)],
    groups.map(group =>
      h.div(
        [h.Role('presentation'), h.Class(styles.group), h.DataAttribute('settings-group', group.title)],
        [
          h.h3([h.Class(styles.groupTitle), h.AriaHidden(true)], [group.title]),
          ...group.sections.map(section => {
            const index = options.flat.findIndex(entry => entry.value === section.value)
            const shown = section.value === options.selected
            const isFocused = section.value === options.focused
            return h.keyed('button')(
              section.value,
              [
                h.Id(`settings-section-${index}`),
                h.Role('tab'),
                h.Type('button'),
                h.AriaSelected(shown),
                h.Tabindex(isFocused ? 0 : -1),
                ...(shown ? [h.AriaControls('settings-section-panel')] : []),
                h.DataAttribute('settings-section', section.value),
                h.Class(styles.section),
                h.OnClick(Message.Opened({ value: section.value, push: options.phone })),
                h.OnKeyDownPreventDefault(key => {
                  if (key === 'Enter' || key === ' ') return Option.some(Message.Opened({ value: section.value, push: options.phone }))
                  const target = targetIndex(options.flat.length, index, key)
                  const next = options.flat[target]
                  return target === index || next === undefined ? Option.none() : Option.some(Message.Focused({ index: target, value: next.value }))
                }),
              ],
              [h.span([], [section.label])],
            )
          }),
        ],
      ),
    ),
  )

const view = defineView<Model, Message, SettingsSectionsInputs>((model, inputs, h) => {
  const all = sections()
  const grouped = SettingsGroups.filter(SettingsGroups.group(all), { query: model.query, selected: inputs.selected })
  const flat = grouped.flatMap(group => group.sections)
  const active = flat.find(section => section.value === inputs.selected) ?? flat[0]
  const focused = flat.some(section => section.value === model.focused) ? model.focused : (active?.value ?? '')
  const filter = SettingsGroups.filterNeeded(all.length)
    ? h.input([
        h.Id('settings-filter'),
        h.Type('text'),
        h.Class(styles.filter),
        h.AriaLabel('Filter settings sections'),
        h.Placeholder('Filter sections'),
        h.Value(model.query),
        h.OnInput(value => Message.Filtered({ value })),
        h.OnKeyDownPreventDefault(key =>
          key === 'ArrowDown' && active !== undefined
            ? Option.some(Message.Focused({ index: flat.findIndex(section => section.value === active.value), value: active.value }))
            : Option.none(),
        ),
      ])
    : null
  const nav = h.div([h.Class(styles.nav)], [filter, list(grouped, { focused, selected: inputs.selected, phone: inputs.phone, flat }, h)])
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
  if (!inputs.phone) return h.div([h.Class(styles.layout)], [nav, panel])
  if (!model.pushed) return h.div([h.Class(styles.layout)], [nav])
  return h.div(
    [h.Class(styles.layout)],
    [
      h.div(
        [h.Class(styles.phoneHead)],
        [
          h.button(
            [h.Id('settings-section-back'), h.Type('button'), h.Class(styles.back), h.OnClick(Message.Back())],
            [h.span([h.Class(styles.backIcon)], [icon('chevron', h, 'sm')]), 'Back'],
          ),
          h.span([h.Class(styles.phoneTitle)], [active?.label ?? 'Settings']),
        ],
      ),
      panel,
    ],
  )
})

export const body: Bundle.Body<Model, Message, void, SettingsSectionsOut, never, SettingsSectionsInputs> = { update, view }
