import { UiSchema } from '@effect/ui'
import { Html } from '@effect/ui/html'
import { Button } from '@effect/ui-kit'
import { Schema } from 'effect'

import { css } from '../design/css.ts'
import { buttonClasses } from '../ui/button-classes.ts'
import { overlayStyles } from './overlay-styles.ts'
import { shortcutGroups, type Shortcut, type ShortcutGroup } from './shortcuts-list.ts'

/**
 * The keyboard shortcut sheet (`plans/onboarding.md`, chunk G) as an Effect UI component: the bindings the shell really
 * answers, grouped and filterable, opened with `?` and closed with Escape or its Close button. The list is data
 * (`shortcuts.ts`), so the sheet names no binding the shell does not answer.
 */

const ShortcutsMessage = UiSchema.TaggedEnum({
  Searched: { value: Schema.String },
  ClickedClose: {},
})
type ShortcutsMessage = typeof ShortcutsMessage.Type

/** The sheet tells the shell one thing: it is closed now (the shell owns whether it is open). */
export const ShortcutsEvents = UiSchema.TaggedEnum({ Closed: {} })

const ShortcutsModel = Schema.Struct({ query: Schema.String })

const isApple = (): boolean => /mac|iphone|ipad/iu.test(`${navigator.platform} ${navigator.userAgent}`)

/** One key, as the user's keyboard prints it: `Mod` resolves to ⌘ or Ctrl, the arrows to their glyphs. */
const keyLabel = (key: string, apple: boolean): string => {
  if (key === 'Mod') return apple ? '⌘' : 'Ctrl'
  if (key === 'ArrowUp') return '↑'
  if (key === 'ArrowDown') return '↓'
  if (key === 'Shift') return '⇧'
  return key
}

const keysLabel = (shortcut: Shortcut, apple: boolean): string => shortcut.keys.map(key => keyLabel(key, apple)).join('+')

const matches = (shortcut: Shortcut, query: string, apple: boolean): boolean => {
  if (query === '') return true
  return `${shortcut.action} ${keysLabel(shortcut, apple)} ${shortcut.keys.join('+')}`.toLowerCase().includes(query.toLowerCase())
}

const visibleGroups = (query: string, apple: boolean): ReadonlyArray<ShortcutGroup> =>
  shortcutGroups.flatMap(group => {
    const shortcuts = group.shortcuts.filter(shortcut => matches(shortcut, query, apple))
    return shortcuts.length === 0 ? [] : [{ title: group.title, shortcuts }]
  })

const styles = {
  panel: css.class({
    position: 'absolute',
    top: '10vh',
    right: 0,
    left: 0,
    display: 'flex',
    flexDirection: 'column',
    gap: 1.5,
    width: 'min(560px, calc(100vw - 32px))',
    maxHeight: 'min(70dvh, 640px)',
    marginInline: 'auto',
    padding: 2,
    overflow: 'hidden',
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: 'border-strong',
    borderRadius: 'lg',
    backgroundColor: 'bg-raised',
    boxShadow: 'popover',
    phone: { top: '8px', right: '8px', left: '8px', width: 'auto', maxHeight: 'calc(100dvh - 16px)', padding: 1.5 },
  }),
  head: css.class({ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 1.5, flex: 'none' }),
  title: css.class({ margin: 0, fontSize: 'lg', fontWeight: 'semibold' }),
  search: css.class({
    flex: 'none',
    boxSizing: 'border-box',
    minHeight: '34px',
    paddingBlock: 0,
    paddingInline: 1.25,
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: 'border',
    borderRadius: 'md',
    backgroundColor: 'bg',
    color: 'fg',
    font: 'inherit',
    fontSize: 'md',
    outline: 'none',
    _focus: { borderColor: 'accent' },
    phone: { minHeight: '44px' },
  }),
  groups: css.class({ minHeight: 0, overflowY: 'auto', display: 'flex', flexDirection: 'column', gap: 1.5 }),
  group: css.class({ display: 'flex', flexDirection: 'column', gap: 0.5 }),
  groupTitle: css.class({ margin: 0, color: 'fg-subtle', fontSize: 'xs', fontWeight: 'medium' }),
  table: css.class({ width: '100%', borderCollapse: 'collapse' }),
  row: css.class({ '& + &': { borderTopWidth: '1px', borderTopStyle: 'solid', borderTopColor: 'border' } }),
  keyCell: css.class({ width: '1%', paddingBlock: 0.75, paddingRight: 2, textAlign: 'left', verticalAlign: 'top', whiteSpace: 'nowrap' }),
  actionCell: css.class({ paddingBlock: 0.75, textAlign: 'left', verticalAlign: 'top', fontSize: 'sm' }),
  keys: css.class({
    display: 'inline-block',
    paddingBlock: 0.25,
    paddingInline: 0.75,
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: 'border',
    borderRadius: 'sm',
    backgroundColor: 'bg-muted',
    color: 'fg',
    fontFamily: 'mono',
    fontSize: 'xs',
  }),
}

const ShortcutsDef = Html.component({
  name: 'Shortcuts',
  model: ShortcutsModel,
  message: ShortcutsMessage,
  events: ShortcutsEvents,
})

const groupView = (h: Html.Tags<ShortcutsMessage>, group: ShortcutGroup, apple: boolean) =>
  h.section
    .key(group.title)
    .attr('data-shortcut-group', group.title)
    .class(styles.group)
    .children(
      h.h3.class(styles.groupTitle).children(group.title),
      h.table.class(styles.table).children(
        h.tbody(
          ...group.shortcuts.map(shortcut =>
            h.tr
              .key(`${group.title}/${shortcut.keys.join('+')}`)
              .attr('data-shortcut', shortcut.keys.join('+'))
              .class(styles.row)
              .children(
                h.th
                  .attr('scope', 'row')
                  .class(styles.keyCell)
                  .children(h.kbd.class(styles.keys).children(keysLabel(shortcut, apple))),
                h.td.class(styles.actionCell).children(shortcut.action),
              ),
          ),
        ),
      ),
    )

/** The sheet on Effect UI: static data, so it needs no connection and provides no Layer. */
export const Shortcuts = ShortcutsDef.make({
  init: () => ({ query: '' }),
  update: {
    Searched: ($, { value }) => $.set({ query: value }),
    ClickedClose: $ => $.emit(ShortcutsEvents.Closed()),
  },
  view: (h, model) => {
    const apple = isApple()
    const groups = visibleGroups(model.query, apple)
    return h.div
      .attr('id', 'shortcuts-layer')
      .class(overlayStyles.layer)
      .children(
        h.div
          .attr('aria-hidden', 'true')
          .class(overlayStyles.dimmedBackdrop)
          .on('click', () => ShortcutsMessage.ClickedClose()),
        h.section
          .attr('id', 'shortcuts')
          .attr('role', 'dialog')
          .attr('aria-modal', 'true')
          .attr('aria-labelledby', 'shortcuts-title')
          .class(styles.panel)
          // Escape closes the sheet from inside it too; the shell's own binding closes it from anywhere.
          .on('keydown', ({ key }) => (key === 'Escape' ? ShortcutsMessage.ClickedClose() : undefined))
          .children(
            h.header.class(styles.head).children(
              h.h2.attr('id', 'shortcuts-title').class(styles.title).children('Keyboard shortcuts'),
              Button(h, { props: { type: 'button' }, onPress: ShortcutsMessage.ClickedClose() })
                .attr('id', 'shortcuts-close')
                .class(buttonClasses.ghostSm)
                .children('Close'),
            ),
            h.input
              .attr('id', 'shortcuts-search')
              .attr('type', 'search')
              .attr('aria-label', 'Filter shortcuts')
              .attr('placeholder', 'Filter shortcuts')
              .class(styles.search)
              .value(model.query)
              .on('input', ({ value }) => ShortcutsMessage.Searched({ value })),
            groups.length === 0
              ? h.p.attr('id', 'shortcuts-empty').class(overlayStyles.empty).children('No shortcut matches.')
              : h.div
                  .attr('id', 'shortcuts-groups')
                  .class(styles.groups)
                  .children(...groups.map(group => groupView(h, group, apple))),
          ),
      )
  },
})
