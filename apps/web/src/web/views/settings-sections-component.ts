import { Subscription, UiSchema } from '@effect/ui'
import { Html, HtmlCommand } from '@effect/ui/html'
import { Schema, Stream } from 'effect'
import { classes } from '../design/common.ts'
import { css } from '../design/css.ts'
import { iconMasks } from '../icons.ts'
import { SettingsSectionsFacts, settingsSectionsFacts } from './settings-sections-facts.ts'

/**
 * Settings' section list as an Effect UI island: the filter, one vertical tablist grouped by what a section is, and on a
 * phone the Back over a pushed panel. The shell keeps the state its commands and the address bar act on and draws the
 * shown section's panel (`settings-sections-facts.ts`); this reports every choice up and moves the focus between its own
 * rows. The panel lives outside the island, so `@effect/ui-kit`'s Tabs, which draws its panels, does not fit.
 *
 * A keystroke races its echo as in the composer: the filter typed "ab" while the shell still draws "a". The values this
 * reported and has not seen drawn back are `echoes`; any other query (Back, a link) replaces the field's.
 */

export const SettingsSectionsMessage = UiSchema.TaggedEnum({
  Received: { facts: SettingsSectionsFacts },
  Typed: { value: Schema.String },
  Moved: { value: Schema.String },
  Chose: { value: Schema.String },
  BackPressed: {},
  FocusMoved: {},
})

/** What the list asks the shell: the same messages its Foldkit view sent. */
export const SettingsSectionsEvents = UiSchema.TaggedEnum({
  Filtered: { value: Schema.String },
  Focused: { value: Schema.String },
  Opened: { value: Schema.String, push: Schema.Boolean },
  Back: {},
})

const SettingsSectionsModel = Schema.Struct({
  facts: SettingsSectionsFacts,
  query: Schema.String,
  echoes: Schema.Array(Schema.String),
  /** Back was pressed: the next draw without the push puts the focus back on the row that opened the panel. */
  returning: Schema.Boolean,
})
type SettingsSectionsModel = typeof SettingsSectionsModel.Type

const FilterField = Html.ref('SettingsFilter', 'input')
const sectionRef = (value: string) => Html.ref(`SettingsSection-${value}`, 'button')

/** The focused row after an arrow, Home or End: the list wraps, as a vertical tablist does. */
const targetIndex = (length: number, index: number, key: string): number => {
  if (key === 'ArrowDown') return (index + 1) % length
  if (key === 'ArrowUp') return (index - 1 + length) % length
  if (key === 'Home') return 0
  if (key === 'End') return length - 1
  return index
}

const receive = (model: SettingsSectionsModel, facts: SettingsSectionsFacts): Pick<SettingsSectionsModel, 'facts' | 'query' | 'echoes'> => {
  if (facts.query === model.query) return { facts, query: model.query, echoes: [] }
  const late = model.echoes.indexOf(facts.query)
  if (late !== -1) return { facts, query: model.query, echoes: model.echoes.slice(late + 1) }
  return { facts, query: facts.query, echoes: [] }
}

const styles = {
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
  group: css.class({ display: 'flex', flexDirection: 'column', gap: 0.25, '& + &': { marginTop: 1 } }),
  groupTitle: css.class({
    margin: 0,
    paddingInline: 1.5,
    paddingTop: 1.5,
    paddingBottom: 0.5,
    color: 'fg-subtle',
    fontSize: 'xs',
    fontWeight: 'semibold',
    textTransform: 'uppercase',
    letterSpacing: 'open',
  }),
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
  backIcon: css.class({ transform: 'rotate(180deg)' }),
  phoneTitle: css.class({ minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', fontSize: 'md', fontWeight: 'semibold' }),
}

const SettingsSectionsDef = Html.component({
  name: 'SettingsSections',
  model: SettingsSectionsModel,
  message: SettingsSectionsMessage,
  events: SettingsSectionsEvents,
})

const focusRow = (facts: SettingsSectionsFacts) =>
  facts.focused === ''
    ? HtmlCommand.focus(FilterField, () => SettingsSectionsMessage.FocusMoved())
    : HtmlCommand.focus(sectionRef(facts.focused), () => SettingsSectionsMessage.FocusMoved())

export const SettingsSections = SettingsSectionsDef.make({
  init: $ => {
    const facts = settingsSectionsFacts.current()
    return $.set({ facts, query: facts.query, echoes: [], returning: false })
  },
  subscriptions: () => [Subscription.make('facts', settingsSectionsFacts.changes.pipe(Stream.map(facts => SettingsSectionsMessage.Received({ facts }))))],
  update: {
    Received: ($, { facts }) => {
      const next = $.evolve(receive($.model, facts))
      if (!$.model.returning || facts.pushed) return next
      return next.evolve({ returning: false }).run(focusRow(facts))
    },
    Typed: ($, { value }) => $.evolve({ query: value, echoes: [...$.model.echoes, value] }).emit(SettingsSectionsEvents.Filtered({ value })),
    Moved: ($, { value }) =>
      $.evolve({ facts: { ...$.model.facts, focused: value } })
        .run(HtmlCommand.focus(sectionRef(value), () => SettingsSectionsMessage.FocusMoved()))
        .emit(SettingsSectionsEvents.Focused({ value })),
    Chose: ($, { value }) => $.emit(SettingsSectionsEvents.Opened({ value, push: $.model.facts.phone })),
    BackPressed: $ => $.evolve({ returning: true }).emit(SettingsSectionsEvents.Back()),
    FocusMoved: $ => $,
  },
  view: (h, model) => {
    const facts = model.facts
    if (facts.phone && facts.pushed)
      return h.div.class(styles.phoneHead).children(
        h.button
          .attr('id', 'settings-section-back')
          .attr('type', 'button')
          .class(styles.back)
          .on('click', () => SettingsSectionsMessage.BackPressed())
          .children(h.span.class(classes(iconMasks.chevron, styles.backIcon)).attr('aria-hidden', 'true'), 'Back'),
        h.span.class(styles.phoneTitle).children(facts.activeLabel === '' ? 'Settings' : facts.activeLabel),
      )
    const flat = facts.groups.flatMap(group => group.sections)
    const active = flat.find(section => section.value === facts.selected)
    const filter = facts.filter
      ? h.input
          .ref(FilterField)
          .attr('id', 'settings-filter')
          .attr('type', 'text')
          .class(styles.filter)
          .attr('aria-label', 'Filter settings sections')
          .attr('placeholder', 'Filter sections')
          .value(model.query)
          .on('input', ({ value }) => SettingsSectionsMessage.Typed({ value }))
          .on('keydown', ({ key }) => (key === 'ArrowDown' && active !== undefined ? SettingsSectionsMessage.Moved({ value: active.value }) : undefined), {
            preventDefault: true,
          })
      : false
    return h.div.class(styles.nav).children(
      filter,
      h.div
        .attr('role', 'tablist')
        .attr('aria-label', 'Settings sections')
        .attr('aria-orientation', 'vertical')
        .class(styles.tablist)
        .children(
          ...facts.groups.map(group =>
            h.div
              .key(group.title)
              .attr('role', 'presentation')
              .class(styles.group)
              .attr('data-settings-group', group.title)
              .children(
                // A group named after one of its own rows ("Plugins" over the Plugins section) draws no heading: two rows of
                // the same word read as a duplicate rather than as a group (QA 2026-11-29, mobile web at 390 px).
                group.sections.some(section => section.label === group.title)
                  ? null
                  : h.h3.class(styles.groupTitle).attr('aria-hidden', 'true').children(group.title),
                ...group.sections.map(section => {
                  const shown = section.value === facts.selected
                  return h.button
                    .key(section.value)
                    .ref(sectionRef(section.value))
                    .attr('id', `settings-section-${section.index}`)
                    .attr('role', 'tab')
                    .attr('type', 'button')
                    .attr('aria-selected', String(shown))
                    .attr('tabindex', section.value === facts.focused ? '0' : '-1')
                    .attr('aria-controls', shown ? 'settings-section-panel' : undefined)
                    .attr('data-settings-section', section.value)
                    .class(styles.section)
                    .on('click', () => SettingsSectionsMessage.Chose({ value: section.value }))
                    .on(
                      'keydown',
                      ({ key }) => {
                        if (key === 'Enter' || key === ' ') return SettingsSectionsMessage.Chose({ value: section.value })
                        const target = targetIndex(flat.length, section.index, key)
                        const next = flat[target]
                        return target === section.index || next === undefined ? undefined : SettingsSectionsMessage.Moved({ value: next.value })
                      },
                      { preventDefault: true },
                    )
                    .children(h.span.children(section.label))
                }),
              ),
          ),
        ),
    )
  },
})
