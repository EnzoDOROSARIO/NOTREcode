import { Subscription, UiSchema } from '@effect/ui'
import { Html, HtmlCommand } from '@effect/ui/html'
import { Option, Schema, Stream } from 'effect'
import { classes } from '../design/common.ts'
import { css } from '../design/css.ts'
import { iconMasks } from '@maocode/web-plugin/icons'
import { PaletteCommand, pageCommandId } from '../ui-control/palette-command.ts'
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
  /** A row was pressed with a mouse or pen: the layout drags it over its drop targets, and a drop opens its panel there. */
  PressedRow: { kind: Schema.String, section: Schema.String, title: Schema.String, x: Schema.Number, y: Schema.Number },
  /** A row's ⋯ was pressed (or its row got the context-menu key): its menu opens, or closes when it was open. */
  MenuToggled: { value: Schema.String },
  /** The ⋯ button's box, measured once it is pressed: the popup sits under it, right-aligned. */
  MenuPlaced: { value: Schema.String, right: Schema.Number, top: Schema.Number, bottom: Schema.Number },
  /** Escape with the menu open: the menu closes, the dialog stays, and the focus goes back to its ⋯. */
  MenuDismissed: { value: Schema.String },
  /** Move to folder…: the menu lists the rail's folders. */
  FoldersShown: {},
  MenuClosed: {},
  /** A menu item: one of the page's typed commands. */
  Ran: { command: PaletteCommand },
  Opened: { kind: Schema.String, section: Schema.String, title: Schema.String, docked: Schema.Boolean },
  Closed: { panel: Schema.String },
})

/** What the list asks the shell. */
export const SettingsSectionsEvents = UiSchema.TaggedEnum({
  ChoseOrigin: { origin: SettingsOrigin },
  Focused: { value: Schema.String },
  Opened: { value: Schema.String, push: Schema.Boolean },
  Back: {},
  Ran: { command: PaletteCommand },
  /** The layout's `layout.open` and `layout.close`, as the page's tools run them: a panel opened (on the left rail when `docked`) or closed. */
  OpenedPanel: { kind: Schema.String, section: Schema.String, title: Schema.String, docked: Schema.Boolean },
  ClosedPanel: { panel: Schema.String },
  /** A row pressed: the shell starts the layout's own press, so a drop opens the section where it lands. */
  PressedSource: { kind: Schema.String, section: Schema.String, title: Schema.String, x: Schema.Number, y: Schema.Number },
})

const SettingsSectionsModel = Schema.Struct({
  facts: SettingsSectionsFacts,
  /** The row whose ⋯ menu is open (`''`: none), and whether it lists the folders. */
  menu: Schema.String,
  folders: Schema.Boolean,
  /** The open menu's anchor, in the viewport: its ⋯ button's right, top and bottom edges (`placed` false until measured). */
  anchor: Schema.Struct({ right: Schema.Number, top: Schema.Number, bottom: Schema.Number }),
  placed: Schema.Boolean,
  /** Back was pressed: the next draw without the push puts the focus back on the row that opened the panel. */
  returning: Schema.Boolean,
})

const sectionRef = (value: string) => Html.ref(`SettingsSection-${value}`, 'button')

const moreRef = (value: string) => Html.ref(`SettingsMore-${value}`, 'button')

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
  rowLabel: css.class({ flex: '1 1 auto', minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }),
  kept: css.class({ flex: 'none', width: '12px', height: '12px', color: 'fg-subtle' }),
  opens: css.class({ flex: 'none', width: '14px', height: '14px', color: 'fg-muted', transform: 'rotate(-45deg)' }),
  // A row and its ⋯: the ⋯ shows while the row is hovered, holds the focus or has its menu open; a phone always shows it.
  row: css.class({
    position: 'relative',
    display: 'flex',
    alignItems: 'center',
    '& > [data-settings-section]': { paddingRight: 4 },
    _hover: { '& > [data-settings-more]': { opacity: 1 } },
    '&:focus-within > [data-settings-more], &[data-menu-open="true"] > [data-settings-more]': { opacity: 1 },
  }),
  more: css.class({
    position: 'absolute',
    right: '4px',
    top: '50%',
    transform: 'translateY(-50%)',
    display: 'inline-flex',
    alignItems: 'center',
    justifyContent: 'center',
    width: '24px',
    height: '24px',
    padding: 0,
    borderWidth: 0,
    borderRadius: 'sm',
    backgroundColor: 'transparent',
    color: 'fg-muted',
    cursor: 'pointer',
    opacity: 0,
    _hover: { backgroundColor: 'bg-active', color: 'fg' },
    phone: { opacity: 1, width: '44px', height: '44px', right: '0px' },
  }),
  // A press outside the menu closes it, as outside any menu.
  layer: css.class({ position: 'fixed', inset: 0, zIndex: 2 }),
  // Drawn at the viewport, not in the row: an absolutely placed popup inside the list's scroll box added its own height to
  // the list's scrollable area and was clipped by it at the list's last rows (PP2). `right`/`top`/`bottom` come inline.
  menu: css.class({
    position: 'fixed',
    zIndex: 3,
    display: 'flex',
    flexDirection: 'column',
    maxHeight: 'calc(100dvh - 16px)',
    overflowY: 'auto',
    minWidth: '200px',
    padding: 0.5,
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: 'border',
    borderRadius: 'lg',
    backgroundColor: 'bg-raised',
    color: 'fg',
    boxShadow: 'popover',
  }),
  menuItem: css.class({
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 1,
    minHeight: '32px',
    paddingInline: 1,
    borderWidth: 0,
    borderRadius: 'sm',
    backgroundColor: 'transparent',
    color: 'fg',
    font: 'inherit',
    fontSize: 'sm',
    textAlign: 'left',
    cursor: 'pointer',
    _hover: { backgroundColor: 'bg-hover' },
    _focusVisible: { backgroundColor: 'bg-hover', outlineWidth: 0 },
    phone: { minHeight: '44px' },
  }),
  menuRule: css.class({ height: '1px', marginBlock: 0.5, backgroundColor: 'border' }),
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

type FactsSection = SettingsSectionsFacts['groups'][number]['sections'][number]

/** The rail view showing a row: its own `settings-section` panel, or the kind the row opens; `undefined` when not kept. */
const keptOf = (facts: SettingsSectionsFacts, section: FactsSection) =>
  facts.rail.find(entry => (section.opens === '' ? entry.kind === 'settings-section' && entry.section === section.value : entry.kind === section.opens))

const run = (name: string, input: Schema.Json) => SettingsSectionsMessage.Ran({ command: { id: pageCommandId(name), input } })

/** A row's press: its section here, or the page it opens in the layout. */
const choose = (section: FactsSection) =>
  section.opens === ''
    ? SettingsSectionsMessage.Chose({ value: section.value })
    : SettingsSectionsMessage.Opened({ kind: section.opens, section: section.value, title: section.label, docked: false })

/**
 * Where the popup sits: right-aligned to its ⋯ and under it, above it when the window leaves no room below, always inside
 * the window. Its height is an entry's own height (44 px under a finger, 32 px with a pointer) plus the box's padding.
 */
const popupPlace = (anchor: { readonly right: number; readonly top: number; readonly bottom: number }, entries: number, phone: boolean) => {
  const width = 200
  const height = entries * (phone ? 44 : 32) + 10
  const right = Math.max(8, Math.min(globalThis.innerWidth - anchor.right, globalThis.innerWidth - width - 8))
  const below = anchor.bottom + height + 8 <= globalThis.innerHeight
  return below ? `right:${right}px;top:${anchor.bottom}px` : `right:${right}px;bottom:${Math.max(8, globalThis.innerHeight - anchor.top)}px`
}

/**
 * A row's ⋯ menu as DSH's settings column has it, each item one of the page's typed commands: Keep in sidebar opens the
 * section on its own on the left rail (`layout.open`; Remove from sidebar closes it), Move to folder… and Remove from
 * folder are the rail's `page.rail.folder.*`.
 */
const menuView = SettingsSectionsDef.fragment((h, model: typeof SettingsSectionsModel.Type, section: FactsSection) => {
  const item = (label: string, message: typeof SettingsSectionsMessage.Type, marker: string, more?: boolean) =>
    h.button
      .key(marker)
      .attr('type', 'button')
      .attr('role', 'menuitem')
      .attr('data-settings-menu-item', marker)
      .class(styles.menuItem)
      .on('click', () => message)
      .children(label, more === true ? h.span.class(iconMasks.chevron).attr('aria-hidden', 'true') : null)
  const rail = keptOf(model.facts, section)
  const kept = rail?.panel ?? ''
  const folder = rail?.folder ?? ''
  const items = model.folders
    ? [
        ...model.facts.folders
          .filter(each => each.id !== folder)
          .map(each => item(each.name === '' ? each.id : each.name, run('rail.folder.add', { panel: kept, onto: each.id }), `folder:${each.id}`)),
        item('New folder', run('rail.folder.create', { panels: [kept] }), 'new-folder'),
      ]
    : [
        kept === ''
          ? item('Keep in sidebar', SettingsSectionsMessage.Opened({ kind: section.opens, section: section.value, title: section.label, docked: true }), 'keep')
          : item('Remove from sidebar', SettingsSectionsMessage.Closed({ panel: kept }), 'unkeep'),
        kept === '' ? null : item('Move to folder…', SettingsSectionsMessage.FoldersShown(), 'move', true),
        kept === '' || folder === '' ? null : h.div.class(styles.menuRule).attr('role', 'separator'),
        kept === '' || folder === '' ? null : item('Remove from folder', run('rail.folder.remove', { panel: kept }), 'remove-folder'),
      ]
  return [
    h.div
      .key('layer')
      .class(styles.layer)
      .attr('aria-hidden', 'true')
      .on('click', () => SettingsSectionsMessage.MenuClosed()),
    h.div
      .key('menu')
      .attr('role', 'menu')
      .attr('aria-label', `${section.label} actions`)
      .attr('data-settings-menu', section.value)
      .attr('style', popupPlace(model.anchor, items.filter(each => each !== null).length, model.facts.phone))
      .class(styles.menu)
      .on('keydown', ({ key }) => (key === 'Escape' ? SettingsSectionsMessage.MenuDismissed({ value: section.value }) : undefined), { preventDefault: true })
      .children(items),
  ]
})

export const SettingsSections = SettingsSectionsDef.make({
  init: $ =>
    $.set({ facts: settingsSectionsFacts.current(), returning: false, menu: '', folders: false, anchor: { right: 0, top: 0, bottom: 0 }, placed: false }),
  subscriptions: () => [Subscription.make('facts', settingsSectionsFacts.changes.pipe(Stream.map(facts => SettingsSectionsMessage.Received({ facts }))))],
  update: {
    Received: ($, { facts }) => {
      const next = $.evolve({ facts })
      if (!$.model.returning || facts.pushed || facts.focused === '') return next
      return next.evolve({ returning: false }).run(HtmlCommand.focus(sectionRef(facts.focused), () => SettingsSectionsMessage.FocusMoved()))
    },
    ChoseOrigin: ($, { origin }) => $.emit(SettingsSectionsEvents.ChoseOrigin({ origin })),
    PressedRow: ($, row) => $.emit(SettingsSectionsEvents.PressedSource(row)),
    Moved: ($, { value }) =>
      $.evolve({ facts: { ...$.model.facts, focused: value } })
        .run(HtmlCommand.focus(sectionRef(value), () => SettingsSectionsMessage.FocusMoved()))
        .emit(SettingsSectionsEvents.Focused({ value })),
    Chose: ($, { value }) => $.emit(SettingsSectionsEvents.Opened({ value, push: $.model.facts.phone })),
    BackPressed: $ => $.evolve({ returning: true }).emit(SettingsSectionsEvents.Back()),
    FocusMoved: $ => $,
    MenuToggled: ($, { value }) =>
      $.model.menu === value
        ? $.evolve({ menu: '', folders: false, placed: false })
        : $.evolve({ menu: value, folders: false, placed: false }).run(
            HtmlCommand.measure(moreRef(value), rect =>
              Option.match(rect, {
                onNone: () => SettingsSectionsMessage.MenuClosed(),
                onSome: box => SettingsSectionsMessage.MenuPlaced({ value, right: box.right, top: box.top, bottom: box.bottom }),
              }),
            ),
          ),
    // Measured after the press: drawn without an anchor, the popup flashed at the window's corner for a frame.
    MenuPlaced: ($, { value, right, top, bottom }) => ($.model.menu === value ? $.evolve({ anchor: { right, top, bottom }, placed: true }) : $),
    // The ⋯ holds the focus after the press, so it answers Escape, before the dialog's own listener does.
    MenuDismissed: ($, { value }) =>
      $.model.menu === value
        ? $.evolve({ menu: '', folders: false, placed: false }).run(HtmlCommand.focus(moreRef(value), () => SettingsSectionsMessage.FocusMoved()))
        : $,
    FoldersShown: $ => $.evolve({ folders: true }),
    MenuClosed: $ => $.evolve({ menu: '', folders: false, placed: false }),
    Ran: ($, { command }) => $.evolve({ menu: '', folders: false }).emit(SettingsSectionsEvents.Ran({ command })),
    Opened: ($, opened) => $.evolve({ menu: '', folders: false }).emit(SettingsSectionsEvents.OpenedPanel(opened)),
    Closed: ($, { panel }) => $.evolve({ menu: '', folders: false }).emit(SettingsSectionsEvents.ClosedPanel({ panel })),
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
      h.div
        .key('settings-sections-scroll')
        .class(styles.scroll)
        .children(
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
                      const tab = h.button
                        .ref(sectionRef(section.value))
                        .attr('id', `settings-section-${section.index}`)
                        .attr('role', 'tab')
                        .attr('type', 'button')
                        .attr('aria-selected', String(shown))
                        .attr('tabindex', section.value === facts.focused ? '0' : '-1')
                        .attr('aria-controls', shown ? 'settings-section-panel' : undefined)
                        .attr('data-settings-section', section.value)
                        .class(styles.section)
                        .on('click', () => choose(section))
                        .on('pointerdown', pointer =>
                          pointer.button === 0 && pointer.pointerType !== 'touch'
                            ? SettingsSectionsMessage.PressedRow({
                                kind: section.opens === '' ? 'settings-section' : section.opens,
                                section: section.value,
                                title: section.label,
                                x: pointer.x,
                                y: pointer.y,
                              })
                            : undefined,
                        )
                        .on(
                          'keydown',
                          ({ key }) => {
                            if (key === 'Enter' || key === ' ') return choose(section)
                            if (key === 'ContextMenu') return SettingsSectionsMessage.MenuToggled({ value: section.value })
                            // Escape closes this row's menu and leaves the dialog, as Escape with the menu's focus does.
                            if (key === 'Escape' && model.menu === section.value) return SettingsSectionsMessage.MenuDismissed({ value: section.value })
                            const target = targetIndex(flat.length, section.index, key)
                            const next = flat[target]
                            return target === section.index || next === undefined ? undefined : SettingsSectionsMessage.Moved({ value: next.value })
                          },
                          { preventDefault: true },
                        )
                        .children(
                          h.span.class(classes(section.icon, styles.rowIcon, toneOf[group.category])).attr('aria-hidden', 'true'),
                          h.span.class(styles.rowLabel).children(section.label),
                          keptOf(facts, section) === undefined
                            ? null
                            : h.span.class(classes(iconMasks.pin, styles.kept)).attr('data-tip', 'In the sidebar').attr('aria-hidden', 'true'),
                          // DSH's ↗: the row opens its page in the layout, not a section here.
                          section.opens === ''
                            ? null
                            : h.span.class(classes(iconMasks.arrowRight, styles.opens)).attr('data-settings-opens', section.opens).attr('aria-hidden', 'true'),
                        )
                      const open = model.menu === section.value
                      return h.div
                        .key(section.value)
                        .attr('role', 'presentation')
                        .class(styles.row)
                        .attr('data-menu-open', String(open))
                        .children(
                          tab,
                          // DSH's row ⋯ (Keep in sidebar, Move to folder…, Remove from folder); the context-menu key on the row opens it too.
                          h.button
                            .ref(moreRef(section.value))
                            .attr('type', 'button')
                            .attr('tabindex', '-1')
                            .attr('aria-label', `More for ${section.label}`)
                            .attr('aria-haspopup', 'menu')
                            .attr('aria-expanded', String(open))
                            .attr('data-settings-more', section.value)
                            .class(styles.more)
                            .on('click', () => SettingsSectionsMessage.MenuToggled({ value: section.value }))
                            .on(
                              'keydown',
                              ({ key }) =>
                                key === 'Escape' && model.menu === section.value ? SettingsSectionsMessage.MenuDismissed({ value: section.value }) : undefined,
                              { preventDefault: true },
                            )
                            .children(h.span.class(iconMasks.dots).attr('aria-hidden', 'true')),
                          open && model.placed ? menuView(h, model, section) : null,
                        )
                    }),
                  ),
              ),
            ),
        ),
    )
  },
})
