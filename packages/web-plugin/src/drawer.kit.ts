import { UiSchema } from '@effect/ui'
import { Html } from '@effect/ui/html'
import { Drawer } from '@effect/ui-kit'
import { css } from '@notrecode/design/css'
import { Schema } from 'effect'
import { buttonClasses } from './button-classes.ts'
import { phoneTargets } from './design.ts'
import { KitAction, type KitEntry } from './kit.ts'

/**
 * The kit's Drawer: the overlay the replay scrubber shows its options in, drawn as one live demo holding its own open
 * state, so the viewer opens it, swipes it away or presses its rows as a phone would. The look is the consumer's own
 * (the drawer is headless): a sheet docked to the screen's bottom, a drag handle, then the rows.
 */

const styles = {
  backdrop: css.class({ position: 'fixed', inset: 0, backgroundColor: 'backdrop' }),
  viewport: css.class({ position: 'fixed', inset: 0, display: 'flex', alignItems: 'flex-end', justifyContent: 'center', pointerEvents: 'none' }),
  sheet: css.class({
    boxSizing: 'border-box',
    width: '100%',
    maxHeight: '80vh',
    overflowY: 'auto',
    paddingTop: 1,
    paddingInline: 2,
    paddingBottom: 2,
    borderTopLeftRadius: 'lg',
    borderTopRightRadius: 'lg',
    backgroundColor: 'bg-raised',
    boxShadow: 'popover',
    fontSize: 'md',
    outline: 'none',
    pointerEvents: 'auto',
  }),
  handle: css.class({ width: '36px', height: '4px', marginInline: 'auto', marginBottom: 1, borderRadius: 'full', backgroundColor: 'border-strong' }),
  title: css.class({ margin: 0, paddingBlock: 1, fontSize: 'md', fontWeight: 'semibold', color: 'fg' }),
  /** One settings row: its name at the start, its value at the end (iOS Settings). */
  row: css.class({
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: 1.5,
    width: '100%',
    minHeight: '44px',
    paddingInline: 0,
    borderWidth: 0,
    borderBottomWidth: '1px',
    borderStyle: 'solid',
    borderColor: 'border',
    backgroundColor: 'transparent',
    color: 'fg',
    font: 'inherit',
    textAlign: 'left',
    cursor: 'pointer',
  }),
  rowName: css.class({ flex: 'none' }),
  rowValue: css.class({ minWidth: 0, color: 'fg-muted', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }),
}

const Open = Schema.Struct({ open: Schema.Boolean })
const OpenMessage = UiSchema.TaggedEnum({ Toggled: { open: Schema.Boolean }, Picked: { value: Schema.String } })
const NoProps = Schema.Struct({})
const acted = (label: string) => KitAction.Acted({ label })

const rows = [
  { id: 'who', name: 'Who', value: 'Everyone' },
  { id: 'file', name: 'File', value: 'Every file' },
]

const DrawerDemo = Html.component({ name: 'KitDrawerDemo', props: NoProps, model: Open, message: OpenMessage, events: KitAction }).make({
  init: () => ({ open: false }),
  update: {
    Toggled: ($, { open }) => $.evolve({ open }).emit(acted(open ? 'Opened' : 'Closed')),
    Picked: ($, { value }) => $.evolve({ open: false }).emit(acted(`Picked ${value}`)),
  },
  view: (h, model) =>
    Drawer(h, {
      key: 'kit-drawer',
      props: { open: model.open, id: 'kit-drawer', swipeDirection: 'down' },
      onEmit: {
        RequestedOpen: () => OpenMessage.Toggled({ open: true }),
        RequestedClose: () => OpenMessage.Toggled({ open: false }),
        Settled: () => undefined,
        Snapped: () => undefined,
      },
      view: drawer =>
        h.span.children(
          drawer.trigger(h.button).attr('type', 'button').class(buttonClasses.secondary).children('Replay options'),
          drawer.portal(h.dialog.attr('role', 'presentation'))?.children(
            drawer.backdrop(h.div.class(styles.backdrop)),
            drawer.viewport(h.div.class(styles.viewport)).children(
              drawer.popup(h.div.attrs({ role: 'dialog', 'aria-label': 'Replay options' }).class(`${styles.sheet} ${phoneTargets}`)).children(
                h.div.class(styles.handle).attr('aria-hidden', 'true'),
                drawer.title(h.h2.class(styles.title)).children('Replay options'),
                ...rows.map(row =>
                  h.button
                    .attr('type', 'button')
                    .class(styles.row)
                    .on('click', OpenMessage.Picked({ value: row.name }))
                    .children(h.span.class(styles.rowName).children(row.name), h.span.class(styles.rowValue).children(row.value)),
                ),
              ),
            ),
          ) ?? null,
        ),
    }),
})

export const drawerKit: KitEntry = {
  id: 'drawer',
  title: 'Drawer',
  group: 'Overlays',
  source: "import { Drawer } from '@effect/ui-kit'",
  covers: ['@effect/ui-kit#Drawer'],
  description:
    'A panel that slides in from an edge and is swiped away: the caller owns `open` and the look, the kit owns the swipe, focus and dismissal. A bottom sheet carries a drag handle, a title and its rows.',
  keywords: ['sheet', 'bottom sheet', 'swipe', 'modal', 'panel'],
  usage:
    "Drawer(h, { key, props: { open, id, swipeDirection: 'down' }, onEmit: { RequestedOpen, RequestedClose, Settled, Snapped }, view: drawer => h.span.children(drawer.trigger(h.button).children('Options'), drawer.portal(h.dialog)?.children(drawer.backdrop(h.div), drawer.viewport(h.div).children(drawer.popup(h.div).children(…)))) })",
  examples: [
    {
      id: 'bottom-sheet',
      label: 'Press to open, swipe down to close',
      states: ['default', 'open'],
      code: "Drawer(h, { key: 'options', props: { open: model.open, id: 'options', swipeDirection: 'down' }, onEmit: { RequestedOpen: () => Message.Toggled({ open: true }), RequestedClose: () => Message.Toggled({ open: false }), Settled: () => undefined, Snapped: () => undefined }, view: drawer => h.span.children(drawer.trigger(h.button).children('Replay options'), drawer.portal(h.dialog)?.children(drawer.backdrop(h.div.class(backdrop)), drawer.viewport(h.div.class(viewport)).children(drawer.popup(h.div.class(sheet)).children(h.div.class(handle).attr('aria-hidden', 'true'), drawer.title(h.h2).children('Replay options'), …rows)))) })",
      render: (h, act) => DrawerDemo(h, { key: 'kit-drawer-demo', props: {}, onEmit: event => act(event.label) }),
    },
  ],
}
