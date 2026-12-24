import { UiSchema } from '@effect/ui'
import { Html } from '@effect/ui/html'
import { css } from '@notrecode/design/css'
import { classes, phoneTargets } from '@notrecode/web-plugin/design'
import { closeButton } from '@notrecode/web-plugin/dialog-chrome'
import { Schema } from 'effect'

/**
 * The title and the close button of the phone's Status sheet (plans/work/web-thread-ux.md RM-5), in sight while its rows
 * scroll; the desktop overlay has neither. A direct child of the Status box, whose state its style reads. The panel loads
 * it once it is drawn (`thread-panel-part.ts`), so a page pays nothing at its first load for a sheet nobody opened yet.
 */

const styles = {
  head: css.class({
    display: 'none',
    // Spelled whole: nested under `phoneLayout`, the open Status would land before `[data-phone]`, not inside it.
    '[data-phone] [data-open]:not(:has([data-dock-approval])) > &': {
      display: 'flex',
      position: 'sticky',
      top: 0,
      zIndex: 1,
      flex: 'none',
      alignItems: 'center',
      justifyContent: 'space-between',
      backgroundColor: 'bg-raised',
      fontSize: 'sm',
      fontWeight: 'semibold',
    },
  }),
}

const StatusHeadMessage = UiSchema.TaggedEnum({ PressedClose: {} })

export const StatusHeadEvents = UiSchema.TaggedEnum({ Closed: {} })

export const StatusHead = Html.component({
  name: 'StatusHead',
  props: Schema.Struct({}),
  model: Schema.Null,
  message: StatusHeadMessage,
  events: StatusHeadEvents,
}).make({
  init: () => null,
  update: { PressedClose: $ => $.emit(StatusHeadEvents.Closed()) },
  view: h =>
    h.div
      .class(classes(styles.head, phoneTargets))
      .children(h.span.children('Status'), closeButton(h, { onPress: StatusHeadMessage.PressedClose(), label: 'Close Status' })),
})
