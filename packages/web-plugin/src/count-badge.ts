import { css } from '@maocode/design/css'

/**
 * DSH's Inbox pill (owner round 9, r9-img12): how many things wait in a view, on its rail item, its tab, its launcher row
 * and the rail foot's launcher. Accent, white tabular digits, `99+` past 99; `data-tone="danger"` paints it red. A
 * placement joins this class with its own that sets only where the pill sits (position, offsets, margins), so the two
 * never set one property twice.
 */
const pill = css.class({
  display: 'inline-flex',
  alignItems: 'center',
  justifyContent: 'center',
  flex: '0 0 auto',
  boxSizing: 'border-box',
  minWidth: '16px',
  height: '16px',
  paddingInline: 0.5,
  borderRadius: 'full',
  backgroundColor: 'accent',
  color: 'accent-fg',
  fontSize: '3xs',
  fontWeight: 'semibold',
  lineHeight: 'none',
  fontVariantNumeric: 'tabular-nums',
  pointerEvents: 'none',
  '&[data-tone="danger"]': { backgroundColor: 'danger' },
})

/** A pill's text: the count, `99+` past 99. */
const text = (count: number): string => (count > 99 ? '99+' : String(count))

export class CountBadge {
  static readonly pill = pill
  static readonly text = text
}
