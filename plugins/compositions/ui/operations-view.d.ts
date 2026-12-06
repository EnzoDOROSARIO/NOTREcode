// operations-view.js is a classic script the Operations frame loads; importing it publishes `globalThis.operationsView`.
interface OperationRow {
  readonly id: string
  readonly kind: string
  readonly description: string
  readonly implementedBy: string | null
  readonly contributions: number
  readonly direct: boolean
  readonly unresolved: string | null
  /** A seam one plugin provides for another: with no provider enabled it is unprovided, never unresolved. */
  readonly seam?: boolean
}

interface OperationsView {
  readonly group: (
    rows: ReadonlyArray<OperationRow>,
    filters: { readonly query: string; readonly kind: string; readonly only: string },
  ) => ReadonlyArray<{ readonly namespace: string; readonly rows: ReadonlyArray<OperationRow & { readonly name: string }> }>
  readonly counts: (rows: ReadonlyArray<OperationRow>) => Readonly<Record<string, number>>
  readonly extended: (row: OperationRow) => boolean
  /** A seam whose provider is not enabled: listed in muted text, never counted as unresolved. */
  readonly unprovided: (row: OperationRow) => boolean
}

declare global {
  var operationsView: OperationsView
}

export {}
