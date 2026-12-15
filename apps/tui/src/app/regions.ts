import type { Rect } from '../render/screen.ts'

/**
 * The named regions of the TUI frame (AGENTS.md golden rule 1): the shell is a set of parts, not one draw call, and every
 * part the frame paints has its own name here. `view` reports what it drew against this list, so a test, a control
 * command or a plugin reads the frame as data instead of a grid of characters.
 *
 * `tui.thread.card` and `tui.composer.above` are filled from `ui.contributions` (`@notrecode/cli-plugin/tui`), and the
 * status line reports the `tui.status.items` it drew; every other region holds its built-in item, `core:<suffix>`.
 */
export const tuiRegions = [
  'tui.too-small',
  'tui.sidebar',
  'tui.timeline',
  'tui.thread.card',
  'tui.composer.above',
  'tui.composer',
  'tui.slash',
  'tui.mentions',
  'tui.status',
  'tui.overlay',
] as const

export type TuiRegion = (typeof tuiRegions)[number]

/** One region the frame drew: the items filling it (`core:<suffix>` or a contribution's `plugin.id`), and its rectangle. */
export interface FrameRegion {
  readonly name: TuiRegion
  readonly items: ReadonlyArray<string>
  readonly rect: Rect
}

/** The item id of a region's built-in content: `tui.sidebar` draws `core:sidebar`. */
export const coreItemOf = (region: TuiRegion): string => `core:${region.slice('tui.'.length)}`
