import { UiSchema } from '@effect/ui'
import { Html } from '@effect/ui/html'
import { Schema } from 'effect'
import { css } from '../design/css.ts'
import { buttonClasses } from '../ui/button-classes.ts'

/**
 * The toast a view hidden from the rail leaves (dogfood 2026-12-04 #13): the rail's × sits one pixel from the icon, so a
 * mis-click hid Usage with no way back but Organize rail. Linear's and DSH's undo toast, adopted: what happened and
 * Undo, in the window's bottom corner (VS Code's notifications), gone after a few seconds. Undo runs
 * `page.rail.hide { hidden: false }`. Loaded with the first hide, never with the page.
 */
const styles = {
  toast: css.class({
    position: 'fixed',
    right: '16px',
    bottom: '16px',
    zIndex: 60,
    display: 'flex',
    alignItems: 'center',
    gap: 2,
    maxWidth: 'calc(100vw - 16px)',
    paddingBlock: 1,
    paddingInline: 1.5,
    borderWidth: '1px',
    borderStyle: 'solid',
    borderColor: 'border',
    borderRadius: 'lg',
    backgroundColor: 'bg-raised',
    boxShadow: 'popover',
    color: 'fg',
    fontSize: 'sm',
    animation: 'rise 160ms var(--mao-ease-out) both',
    phone: { left: '8px', bottom: '8px' },
  }),
  message: css.class({ minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }),
}

const RailUndoMessage = UiSchema.TaggedEnum({ PressedUndo: {} })
const RailUndoEvents = UiSchema.TaggedEnum({ Undo: {} })

const RailUndoDef = Html.component({
  name: 'RailUndo',
  props: Schema.Struct({ title: Schema.String }),
  model: Schema.Struct({}),
  message: RailUndoMessage,
  events: RailUndoEvents,
})

export const RailUndo = RailUndoDef.make({
  init: $ => $.set({}),
  update: { PressedUndo: $ => $.emit(RailUndoEvents.Undo()) },
  view: h =>
    h.div
      .attr('id', 'rail-undo')
      .attr('role', 'status')
      .class(styles.toast)
      .children(
        h.span.class(styles.message).children(`${h.props.title} hidden from the rail`),
        h.button.attr('type', 'button').attr('data-rail-undo', '').class(buttonClasses.ghostSm).on('click', RailUndoMessage.PressedUndo()).children('Undo'),
      ),
})
