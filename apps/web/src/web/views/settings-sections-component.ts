import { Subscription, UiSchema } from '@effect/ui'
import { Html, HtmlCommand } from '@effect/ui/html'
import { Schema, Stream } from 'effect'
import { classes } from '../design/common.ts'
import { css } from '../design/css.ts'
import { iconMasks } from '@maocode/web-plugin/icons'
import { type SettingsOrigin as Origin, SettingsOrigin } from '../url-state.ts'
import { SettingsSectionsFacts, settingsSectionsFacts } from './settings-sections-facts.ts'

/**
 * Settings' section list as an Effect UI island (DSH's settings shell): the All / maocode / Plugins switch with its
 * counts, one vertical tablist grouped under headings with an icon per row, and on a phone the Back over a pushed
 * panel. The shell keeps the state its commands and the address bar act on, draws the search and the shown section
 * (`settings-sections-facts.ts`); this reports every choice up and moves the focus between its own rows. The panel lives
 * outside the island, so `@effect/ui-kit`'s Tabs, which draws its panels, does not fit.
 */

export const SettingsSectionsMessage = UiSchema.TaggedEnum({
  Received: { facts: SettingsSectionsFacts },
  ChoseOrigin: { origin: SettingsOrigin },
  Moved: { value: Schema.String },
  Chose: { value: Schema.String },
  BackPressed: {},
  FocusMoved: {},
})

/** What the list asks the shell. */
export const SettingsSectionsEvents = UiSchema.TaggedEnum({
  ChoseOrigin: { origin: SettingsOrigin },
  Focused: { value: Schema.String },
  Opened: { value: Schema.String, push: Schema.Boolean },
  Back: {},
})

const SettingsSectionsModel = Schema.Struct({
  facts: SettingsSectionsFacts,
  /** Back was pressed: the next draw without the push puts the focus back on the row that opened the panel. */
  returning: Schema.Boolean,
})

const sectionRef = (value: string) => Html.ref(`SettingsSection-${value}`, 'button')

/** The focused row after an arrow, Home or End: the list wraps, as a vertical tablist does. */
const targetIndex = (length: number, index: number, key: string): number => {
  if (key === 'ArrowDown') return (index + 1) % length
  if (key === 'ArrowUp') return (index - 1 + length) % length
  if (key === 'Home') return 0
  if (key === 'End') return length - 1
  return index
}

const styles = {
  // The All / maocode / Plugins switch stays at the column's top; only the sections under it scroll (owner round 13).
  nav: css.class({
    display: 'flex',
    flexDirection: 'column',
    gap: 1.5,
    flex: '1 1 auto',
    minHeight: 0,
    overflow: 'hidden',
  }),
  scroll: css.class({ flex: '1 1 auto', minHeight: 0, overflowY: 'auto', overscrollBehavior: 'contain', phone: { paddingBottom: 2 } }),
  // DSH's All 47 / DSH 9 / Plugins 38: a segmented switch, the pressed segment raised on the track.
  origins: css.class({
    display: 'flex',
    flex: 'none',
    gap: 0.25,
    padding: 0.25,
    borderRadius: 'md',
    backgroundColor: 'bg-active',
  }),
  origin: css.class({
    display: 'inline-flex',
    alignItems: 'center',
    justifyContent: 'center',
    flex: '1 1 auto',
    gap: 0.75,
    minWidth: 0,
    height: '30px',
    paddingInline: 1,
    borderWidth: 0,
    borderRadius: 'sm',
    backgroundColor: 'transparent',
    color: 'fg-muted',
    font: 'inherit',
    fontSize: 'sm',
    cursor: 'pointer',
    _hover: { color: 'fg' },
    '&[aria-pressed="true"]': { backgroundColor: 'bg-raised', color: 'fg', fontWeight: 'semibold' },
    phone: { height: '40px' },
  }),
  // `fg-muted`: the subtle tone reads 4.2:1 on the pressed segment's fill, under the 4.5:1 the redesign test holds.
  originCount: css.class({ color: 'fg-muted', fontWeight: 'normal', fontVariantNumeric: 'tabular-nums' }),
  empty: css.class({ margin: 0, paddingInline: 1.5, color: 'fg-subtle', fontSize: 'sm' }),
  // DSH's settings column: 16 px above each heading, 2 px between its rows.
  tablist: css.class({ display: 'flex', flexDirection: 'column', gap: 2 }),
  group: css.class({ display: 'flex', flexDirection: 'column', gap: 0.25 }),
  groupTitle: css.class({ margin: 0, paddingInline: 1.5, paddingBottom: 0.5, color: 'fg-muted', fontSize: 'xs', fontWeight: 'medium' }),
  // A 32 px row, its words at the small size, 8 px between the glyph and the words (DSH's `navCell`).
  section: css.class({
    display: 'flex',
    alignItems: 'center',
    gap: 1,
    width: '100%',
    minHeight: '32px',
    paddingLeft: 1.5,
    paddingRight: 1,
    borderWidth: 0,
    borderRadius: 'md',
    backgroundColor: 'transparent',
    color: 'fg',
    font: 'inherit',
    fontSize: 'sm',
    textAlign: 'left',
    cursor: 'pointer',
    _hover: { backgroundColor: 'bg-hover' },
    '&[aria-selected="true"]': { backgroundColor: 'bg-active', fontWeight: 'medium' },
    phone: { minHeight: '44px', fontSize: 'md' },
  }),
  rowIcon: css.class({ flex: 'none', width: '16px', height: '16px' }),
  rowLabel: css.class({ minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }),
  phoneHead: css.class({ display: 'flex', flex: '0 0 auto', alignItems: 'center', gap: 1 }),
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

/**
 * Each heading's identity tone on its rows' glyphs (DSH's settings column: one tone per group, never a state colour), from
 * the six identity slots the Agents directory uses.
 */
const toneOf = {
  general: css.class({ color: 'agent-1' }),
  models: css.class({ color: 'agent-4' }),
  data: css.class({ color: 'agent-6' }),
  advanced: css.class({ color: 'agent-3' }),
  plugins: css.class({ color: 'agent-2' }),
} satisfies Record<SettingsSectionsFacts['groups'][number]['category'], string>

const SettingsSectionsDef = Html.component({
  name: 'SettingsSections',
  model: SettingsSectionsModel,
  message: SettingsSectionsMessage,
  events: SettingsSectionsEvents,
})

export const SettingsSections = SettingsSectionsDef.make({
  init: $ => $.set({ facts: settingsSectionsFacts.current(), returning: false }),
  subscriptions: () => [Subscription.make('facts', settingsSectionsFacts.changes.pipe(Stream.map(facts => SettingsSectionsMessage.Received({ facts }))))],
  update: {
    Received: ($, { facts }) => {
      const next = $.evolve({ facts })
      if (!$.model.returning || facts.pushed || facts.focused === '') return next
      return next.evolve({ returning: false }).run(HtmlCommand.focus(sectionRef(facts.focused), () => SettingsSectionsMessage.FocusMoved()))
    },
    ChoseOrigin: ($, { origin }) => $.emit(SettingsSectionsEvents.ChoseOrigin({ origin })),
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
    const originButton = (origin: Origin, label: string, count: number) =>
      h.button
        .key(origin)
        .attr('type', 'button')
        .attr('id', `settings-origin-${origin}`)
        .attr('aria-pressed', String(facts.origin === origin))
        .class(styles.origin)
        .on('click', () => SettingsSectionsMessage.ChoseOrigin({ origin }))
        .children(label, h.span.class(styles.originCount).children(String(count)))
    return h.div.class(styles.nav).children(
      h.div
        .attr('role', 'group')
        .attr('aria-label', 'Which sections')
        .class(styles.origins)
        .children(
          originButton('all', 'All', facts.counts.all),
          originButton('harness', 'maocode', facts.counts.harness),
          originButton('plugins', 'Plugins', facts.counts.plugins),
        ),
      // Modified with nothing modified is not a search that missed: it says nothing differs (dogfood 2026-12-04 #16).
      flat.length === 0
        ? h.p
            .attr('id', 'settings-sections-empty')
            .class(styles.empty)
            .children(facts.modified && facts.query.trim() === '' ? 'Nothing differs from the defaults.' : 'No section matches.')
        : null,
      h.div.key('settings-sections-scroll').class(styles.scroll).children(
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
                h.h3.class(styles.groupTitle).attr('aria-hidden', 'true').children(group.title),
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
                    .children(
                      h.span.class(classes(section.icon, styles.rowIcon, toneOf[group.category])).attr('aria-hidden', 'true'),
                      h.span.class(styles.rowLabel).children(section.label),
                    )
                }),
              ),
          ),
        ),
      ),
    )
  },
})
