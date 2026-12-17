/**
 * The context column's place beside the thread, as the page settles it from the device's own state
 * (`ShellRead.contextColumnPlace` in `apps/web/src/web/shell/context-column-state.ts`): the 320 px column, or its 40 px
 * toggle. A panel draws the box the place names; the page keeps the store that decides it, so a plugin's view names the
 * vocabulary without the store.
 */
export type ContextColumnPlace = 'column' | 'folded'

/**
 * How wide the column may be (Linear's issue sidebar, VS Code's secondary side bar): 320 px by default, never under 240,
 * and as wide as half the window while the conversation beside it keeps `main` px. `ceiling` only bounds what a device
 * keeps: the room the stage has decides what is drawn.
 */
const bounds = { initial: 320, min: 240, main: 400, share: 0.5, ceiling: 2400 } as const

/** The widest the column may be drawn in a stage `stage` px wide, in a window `viewport` px wide. */
const widest = (room: { readonly stage: number; readonly viewport: number }): number =>
  Math.max(bounds.min, Math.round(Math.min(room.viewport * bounds.share, room.stage - bounds.main)))

/** The same bound in CSS, on the column's box: a width kept on a wider window never squeezes the conversation here. */
const maxWidth = `max(${String(bounds.min)}px, min(${String(bounds.share * 100)}vw, calc(100% - ${String(bounds.main)}px)))`

export class ContextColumnBounds {
  static readonly initial = bounds.initial
  static readonly min = bounds.min
  static readonly ceiling = bounds.ceiling
  static readonly widest = widest
  static readonly maxWidth = maxWidth
}
