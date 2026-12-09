/**
 * A panel page's column: the width a person drags from its edge (DSH's conversation column, generalized to every panel
 * page). The page classes (`panelClasses.page`, `pageLane` and the Settings section page) compose
 * `documentColumnClass`, so a page carries the marker with no markup change of its own; the shell finds the marked
 * column under a panel's host and the one width handle draws it
 * (`apps/web/src/web/views/column-handle-component.ts`).
 *
 * The marker is a plain class, not a style: the handle measures the page's own `maxWidth` and sets a chosen width on
 * it, so an untouched page keeps the default its class always had.
 */
export const documentColumnClass = 'mao-document-column'
