/**
 * A panel page's column: the width a person drags from its edge (DSH's conversation column, generalized to every panel
 * page). The page classes (`panelClasses.page`, `pageLane` and the Settings section page) compose
 * `documentColumnClass`, so a page carries the marker with no markup change of its own; the shell finds the marked
 * column under a panel's host and the one width handle (`./column-handle.ts`) draws it
 * (`apps/web/src/web/views/column-handle-component.ts`).
 *
 * The marker is a plain class, not a style: the handle measures the page's own `maxWidth` and sets a chosen width on
 * it, so an untouched page keeps the default its class always had.
 */
export const documentColumnClass = 'notre-document-column'

/** The columns a panel kind can declare (`PanelKind.pageColumn`): the page's own width, or the lane of a list of rows. */
export type PageColumn = 'page' | 'lane'

/**
 * How a panel kind draws as a page, from what it declares (`PanelKind.pageColumn`): `page` and `lane` are the two page
 * widths, and `false` is a view that fills its pane (a terminal, a browser), which gets no width handle. Undeclared, a
 * panel is a page: golden rule 16, the generic rendering when nobody says otherwise.
 */
export const pageColumnOf = (kind: { readonly pageColumn?: PageColumn | false | undefined }): PageColumn | null =>
  kind.pageColumn === false ? null : (kind.pageColumn ?? 'page')

/**
 * The mark the shell's own page column carries when it wraps a view that brings no page of its own: the handle paints it
 * as the column then, so a panel with no page class still gets a width, and one that brings its own column is found
 * first and keeps the width it chose.
 */
export const documentColumnFallback = 'data-document-column-fallback'
