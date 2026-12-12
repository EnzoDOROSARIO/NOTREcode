import { css } from '@notrecode/design/css'

/**
 * Drag handles, one look everywhere (owner round 21, item 8): its own module, so the layout's boot chunk takes these two
 * classes and not the page's whole icon set.
 */

/** Linear's and Notion's handle: six small dots in two close columns, a quiet 16 px mask. */
export const gripGlyph = css.class({
  display: 'inline-flex',
  flex: 'none',
  width: '16px',
  height: '16px',
  color: 'fg-subtle',
  backgroundColor: 'currentColor',
  maskRepeat: 'no-repeat',
  maskPosition: 'center',
  maskSize: 'contain',
  maskImage: `url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 24 24' stroke='black' stroke-width='3' stroke-linecap='round'%3E%3Cpath d='M9 6h0m6 0h0M9 12h0m6 0h0M9 18h0m6 0h0'/%3E%3C/svg%3E")`,
})

/**
 * What a drag starts from (a header, a tile, a row's grip): an open hand under a mouse and a closed one while pressed;
 * the layout keeps the closed hand over everything the drag then crosses. A finger has no hover, so no cursor.
 */
export const grabHandle = css.class({ cursor: 'grab', userSelect: 'none', _active: { cursor: 'grabbing' } })
