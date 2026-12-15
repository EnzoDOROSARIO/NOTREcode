/**
 * The context column's place beside the thread, as the page settles it from the device's own state
 * (`ShellRead.contextColumnPlace` in `apps/web/src/web/shell/context-column-state.ts`): the 320 px column, or its 40 px
 * toggle. A panel draws the box the place names; the page keeps the store that decides it, so a plugin's view names the
 * vocabulary without the store.
 */
export type ContextColumnPlace = 'column' | 'folded'
