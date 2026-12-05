import { UiSchema } from '@effect/ui'
import { Html } from '@effect/ui/html'
import { Schema } from 'effect'
import { css } from '../design/css.ts'
import { buttonClasses } from '../ui/button-classes.ts'

/**
 * Follow mode's one line (M2): "Following Alice · Stop" while the focused thread tracks Alice, "Stopped following Alice ·
 * Resume" for a moment after an own input ended it. Figma's observation mode names who you follow and stops on your own
 * input; Live Share's follow bar offers the way back. The rail undo toast's seat and look: the bottom corner, one row,
 * no new colour. Loaded with the first follow, never with the page.
 */
const styles = {
  bar: css.class({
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
    phone: { left: '8px', bottom: '8px' },
  }),
  message: css.class({ minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }),
  action: css.class({ phone: { minHeight: '44px' } }),
}

const FollowBarMessage = UiSchema.TaggedEnum({ Pressed: {} })
const FollowBarEvents = UiSchema.TaggedEnum({ Stop: {}, Resume: {} })

const FollowBarDef = Html.component({
  name: 'FollowBar',
  props: Schema.Struct({ name: Schema.String, live: Schema.Boolean }),
  model: Schema.Struct({}),
  message: FollowBarMessage,
  events: FollowBarEvents,
})

export const FollowBar = FollowBarDef.make({
  init: $ => $.set({}),
  update: { Pressed: $ => $.emit($.props.live ? FollowBarEvents.Stop() : FollowBarEvents.Resume()) },
  view: h =>
    h.div
      .attr('id', 'follow-bar')
      .attr('role', 'status')
      .attr('data-live', h.props.live ? 'true' : 'false')
      .class(styles.bar)
      .children(
        h.span.class(styles.message).children(h.props.live ? `Following ${h.props.name}` : `Stopped following ${h.props.name}`),
        h.button
          .attr('type', 'button')
          .attr('id', 'follow-bar-action')
          .class(`${buttonClasses.ghostSm} ${styles.action}`)
          .on('click', FollowBarMessage.Pressed())
          .children(h.props.live ? 'Stop' : 'Resume'),
      ),
})
