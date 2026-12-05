// operations-view.js is a classic script the Operations frame loads; importing it publishes `globalThis.operationsView`.
interface OperationRow {
  readonly id: string
  readonly kind: string
  readonly description: string
  readonly implementedBy: string | null
  readonly contributions: number
  readonly direct: boolean
  readonly unresolved: string | null
}

interface OperationsView {
  readonly group: (
    rows: ReadonlyArray<OperationRow>,
    filters: { readonly query: string; readonly kind: string; readonly only: string },
  ) => ReadonlyArray<{ readonly namespace: string; readonly rows: ReadonlyArray<OperationRow & { readonly name: string }> }>
  readonly counts: (rows: ReadonlyArray<OperationRow>) => Readonly<Record<string, number>>
  readonly extended: (row: OperationRow) => boolean
}

declare global {
  var operationsView: OperationsView
}

export {}
