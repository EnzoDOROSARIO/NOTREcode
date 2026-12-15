import { css } from '@notrecode/design/css'

/**
 * A segmented switch, the pressed segment raised on the track (DSH's All 47 / DSH 9 / Plugins 38): a row of
 * `aria-pressed` buttons, each with its label and a count. Settings' origin filter and Settings › Plugins' filters draw it.
 */
export const segmented = {
  track: css.class({
    display: 'flex',
    flex: 'none',
    gap: 0.25,
    padding: 0.25,
    borderRadius: 'md',
    backgroundColor: 'bg-active',
  }),
  segment: css.class({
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
    whiteSpace: 'nowrap',
    cursor: 'pointer',
    _hover: { color: 'fg' },
    '&[aria-pressed="true"]': { backgroundColor: 'bg-raised', color: 'fg', fontWeight: 'semibold' },
    phone: { height: '40px' },
  }),
  // `fg-muted`: the subtle tone reads 4.2:1 on the pressed segment's fill, under the 4.5:1 the redesign test holds.
  count: css.class({ color: 'fg-muted', fontWeight: 'normal', fontVariantNumeric: 'tabular-nums' }),
}
