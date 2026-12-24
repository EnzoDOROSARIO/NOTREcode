import { Component, Mount } from '@effect/ui'
import type { Html } from '@effect/ui/html'
import { css } from '@notrecode/design/css'
import { pageCode } from '@notrecode/web-plugin/page-part'
import { Effect, Stream } from 'effect'

/**
 * How tall the composer's field is, as the person dragged its top edge (owner 2026-12-17: a long prompt hid the
 * conversation and nothing made the field shorter). The dragged height is the least the field keeps, and it still grows
 * with a longer draft up to its usual ceiling (owner 2026-12-24: one drag had stopped the growing for good). A drag that
 * cuts a long draft off is a ceiling for that draft only: kept, it would hold every later draft on a line or two. Kept
 * per browser, as the context column's width is, and applied to every composer of the page through CSS variables.
 * Double-click (or Home) goes back to the field that only follows its draft.
 */

const composerResize = pageCode(() => import('./composer-resize.ts'))

/** What a drag does loads after the page, as the field it resizes does (`composer-resize.ts`). */
const ResizeComposer = Mount.makeStream('ResizeComposer', { args: {} }, (handle: HTMLElement) =>
  Stream.callback<never>(() => composerResize.pipe(Effect.flatMap(({ ComposerResize }) => ComposerResize.follow(handle)))),
)

// The card's top border, a few px each side of it (VS Code's panel sash); the card is its positioned parent.
const handleClass = css.class({
  position: 'absolute',
  top: '-4px',
  left: 0,
  right: 0,
  zIndex: 1,
  height: '8px',
  cursor: 'ns-resize',
  touchAction: 'none',
  _focusVisible: { outline: 'none' },
  '&::after': {
    content: '""',
    position: 'absolute',
    left: '50%',
    top: '2px',
    width: '24px',
    height: '3px',
    transform: 'translateX(-50%)',
    borderRadius: 'full',
    backgroundColor: 'border',
  },
  '&:focus-visible::after': { width: '40px', backgroundColor: 'accent' },
  hoverable: { '&:hover::after': { width: '40px', backgroundColor: 'border-strong' } },
  phone: { display: 'none' },
})

/** The handle itself, drawn as the composer card's child: the field it resizes is a descendant of that card. */
const drawHandle = <M>(h: Html.H<M>) =>
  h.div
    .key('composer-resize')
    .class(handleClass)
    .attr('data-part', 'composer-resize')
    .attr('role', 'separator')
    .attr('aria-orientation', 'horizontal')
    .attr('aria-label', 'Composer height')
    .attr('data-tip', 'Drag to change the composer height; double-click to reset it')
    .attr('tabindex', '0')
    .onMount(ResizeComposer({}).pipe(Mount.map(() => Component.noop)))

export class ComposerHeight {
  static readonly handle = drawHandle
}
