import type { Html } from '@effect/ui/html'
import { css } from '@maocode/design/css'

const switchStyles = {
  target: css.class({
    display: 'inline-flex',
    alignItems: 'center',
    gap: 1,
    minHeight: '32px',
    padding: 0,
    borderWidth: 0,
    backgroundColor: 'transparent',
    color: 'fg-muted',
    font: 'inherit',
    fontSize: 'xs',
    cursor: 'pointer',
    _disabled: { cursor: 'default', opacity: 0.6 },
    _focusVisible: { outlineWidth: '2px', outlineStyle: 'solid', outlineColor: 'focus', outlineOffset: '2px' },
    phone: { minHeight: '44px', minWidth: '44px' },
    touch: { minHeight: '44px', minWidth: '44px' },
  }),
  track: css.class({
    position: 'relative',
    flex: 'none',
    width: '32px',
    height: '18px',
    borderRadius: 'full',
    backgroundColor: 'border-strong',
    transitionProperty: 'background-color',
    transitionDuration: 'fast',
    transitionTimingFunction: 'out',
    '&::after': {
      content: '""',
      position: 'absolute',
      top: '2px',
      left: '2px',
      width: '14px',
      height: '14px',
      borderRadius: 'round',
      backgroundColor: 'bg-raised',
      boxShadow: 'control',
      transitionProperty: 'transform',
      transitionDuration: 'fast',
      transitionTimingFunction: 'out',
    },
    '[aria-checked="true"] > &': { backgroundColor: 'control-on', '&::after': { transform: 'translateX(14px)' } },
  }),
}

/**
 * DSH's settings switch (a 32 × 18 track), with its words before it when `showLabel`: the AI accounts' "Show this
 * account" and the MCP servers' on/off share it (golden rule 15). A 44 px target on a phone and a touch screen.
 */
export const switchControl = <M>(
  h: Html.Tags<M>,
  input: {
    readonly id: string
    readonly label: string
    readonly checked: boolean
    readonly onToggle: M
    readonly disabled?: boolean
    readonly showLabel: boolean
    /** The words after the track, as DSH's quota card writes "Enable account". */
    readonly labelAfter?: boolean
  },
) =>
  h.button
    .attr('type', 'button')
    .attr('role', 'switch')
    .attr('id', input.id)
    .attr('aria-checked', String(input.checked))
    .attr('aria-label', input.label)
    .attr('disabled', input.disabled === true ? '' : undefined)
    .class(switchStyles.target)
    .on('click', input.onToggle)
    .children(
      ...(input.showLabel && input.labelAfter !== true ? [input.label] : []),
      h.span.class(switchStyles.track).attr('aria-hidden', 'true'),
      ...(input.showLabel && input.labelAfter === true ? [input.label] : []),
    )
