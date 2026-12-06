import { UiSchema } from '@effect/ui'
import { Html } from '@effect/ui/html'
import { Schema } from 'effect'
import { classes } from '../design/common.ts'
import { css } from '../design/css.ts'
import { buttonClasses } from '../ui/button-classes.ts'
import { iconMasks } from '@maocode/web-plugin/icons'

/**
 * Follow mode's frame (owner round 40, after Figma's observation mode, tldraw's following indicator and Zed's followed
 * pane): while the page follows someone, a 2 px outline in their avatar's colour runs round the page, and its bottom
 * edge carries a tab with their name and Stop. Nothing to read in a corner: the whole page says it is not yours right now.
 * The tab stands on the bottom edge, not the top: the top edge is the tab strip at every width, and a tab hung from it
 * covered a tab's title and close button (owner round 44, with eight tabs open); the bottom edge's middle is the status
 * bar's empty span between its two groups.
 * It takes no press but the tab's, and Stop is a follow control, so pressing it is not an own input (`follow.ts`).
 */

/** A participant's palette entry (`participants` AvatarColor) as the page's tones: the cursors' and the avatars' tints. */
// The frame is an inset outline in the person's tone: tokens only, so the atomic sheet spells it.
const edge = { outlineWidth: '2px', outlineStyle: 'solid', outlineOffset: '-2px' } as const
const tones = {
  cobalt: { edge: css.class({ ...edge, outlineColor: 'accent' }), fill: css.class({ backgroundColor: 'accent', color: 'bg' }) },
  green: { edge: css.class({ ...edge, outlineColor: 'success' }), fill: css.class({ backgroundColor: 'success', color: 'bg' }) },
  ink: { edge: css.class({ ...edge, outlineColor: 'fg' }), fill: css.class({ backgroundColor: 'fg', color: 'bg' }) },
} as const
type Tone = keyof typeof tones
const toneOf = (color: string | null): Tone => (color === 'green' || color === 'ink' ? color : 'cobalt')

const styles = {
  frame: css.class({ position: 'fixed', inset: 0, zIndex: 60, pointerEvents: 'none' }),
  // Figma's name tab, stood on the page's bottom edge: square at the bottom, 6 px at the top.
  tab: css.class({
    position: 'absolute',
    bottom: 0,
    left: '50%',
    transform: 'translateX(-50%)',
    display: 'flex',
    alignItems: 'center',
    gap: 0.5,
    maxWidth: 'calc(100vw - 32px)',
    // As tall as the status bar it stands on, so its top edge clears the page above (visual council, round 44).
    paddingBlock: 0,
    paddingLeft: 1.25,
    paddingRight: 0.25,
    borderTopLeftRadius: 'md',
    borderTopRightRadius: 'md',
    fontSize: 'sm',
    fontWeight: 'medium',
    pointerEvents: 'auto',
  }),
  name: css.class({ minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }),
  // The tab's own ink on its colour: the ghost icon button keeps its shape, not its muted grey.
  stop: css.class({ color: 'inherit', _hover: { color: 'inherit', backgroundColor: 'transparent', opacity: 0.8 } }),
}

const FollowFrameMessage = UiSchema.TaggedEnum({ Pressed: {} })
export const FollowFrameEvents = UiSchema.TaggedEnum({ Stop: {} })

const FollowFrameDef = Html.component({
  name: 'FollowFrame',
  props: Schema.Struct({ name: Schema.String, color: Schema.NullOr(Schema.String) }),
  model: Schema.Struct({}),
  message: FollowFrameMessage,
  events: FollowFrameEvents,
})

export const FollowFrame = FollowFrameDef.make({
  init: $ => $.set({}),
  update: { Pressed: $ => $.emit(FollowFrameEvents.Stop()) },
  view: h => {
    const tone = toneOf(h.props.color)
    return h.div
      .attr('id', 'follow-frame')
      .attr('role', 'status')
      .attr('aria-live', 'polite')
      .attr('data-color', tone)
      .class(classes(styles.frame, tones[tone].edge))
      .children(
        h.div
          .class(classes(styles.tab, tones[tone].fill))
          .children(
            h.span.attr('id', 'follow-frame-name').class(styles.name).children(`Following ${h.props.name}`),
            h.button
              .attr('type', 'button')
              .attr('id', 'follow-frame-stop')
              .attr('data-follow-control', '')
              .attr('aria-label', `Stop following ${h.props.name}`)
              .attr('data-tip', 'Stop following (Esc)')
              .class(classes(buttonClasses.iconSm, styles.stop))
              .on('click', FollowFrameMessage.Pressed())
              .children(h.span.class(iconMasks.close).attr('aria-hidden', 'true')),
          ),
      )
  },
})
