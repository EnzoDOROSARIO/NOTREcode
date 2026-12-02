import type { Rect } from '../render/screen.ts'

/**
 * The named regions of the TUI frame (AGENTS.md golden rule 1): the shell is a set of parts, not one draw call, and every
 * part the frame paints has its own name here. `view` reports what it drew against this list, so a test, a control
 * command or a later plugin reads the frame as data instead of a grid of characters.
 *
 * Today each region's content is one built-in item, `core:<suffix>` (`core:sidebar`), which is what a contribution will
 * replace once the TUI has a contribution source.
 */
export const tuiRegions = [
  'tui.too-small',
  'tui.sidebar',
  'tui.timeline',
  'tui.starters',
  'tui.composer',
  'tui.slash',
  'tui.mentions',
  'tui.status',
  'tui.overlay',
] as const

export type TuiRegion = (typeof tuiRegions)[number]

/** One region the frame drew: the item filling it, and the rectangle it was drawn into. */
export interface FrameRegion {
  readonly name: TuiRegion
  readonly item: string
  readonly rect: Rect
}

/** The item id of a region's built-in content: `tui.sidebar` draws `core:sidebar`. */
export const coreItemOf = (region: TuiRegion): string => `core:${region.slice('tui.'.length)}`
