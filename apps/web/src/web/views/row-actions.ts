import { fieldsOf } from '@maocode/runtime-contracts/schema-fields'
import type { RowKind } from '@maocode/runtime-contracts/ui'
import type { PaletteTool } from './palette-tools.ts'

/**
 * Which exposed operations act on one kind of row (Raycast's action panel, generated): an operation whose input takes
 * one of the kind's `fields` as a required top-level text, among the ids its `operations` allows. The same field
 * derivation the CLI's flags and the palette's forms use (`fieldsOf`), so a form opened from here fills the field the
 * match named. Ordered: the kind's `primary` operations in their order, then those the id alone completes, then the
 * rest; ties by operation id.
 */

export interface RowAction {
  readonly operation: string
  /** The input key the row's id fills (`thread`, `threadId`), which the palette's form value is keyed by. */
  readonly field: string
  /** No other required field: the form opens complete, one more Enter runs it. */
  readonly complete: boolean
  readonly readOnly: boolean
}

const allowed = (kind: RowKind, operation: string) =>
  kind.operations === undefined ||
  kind.operations.some(pattern => (pattern.endsWith('.*') ? operation.startsWith(pattern.slice(0, -1)) : operation === pattern))

const actionOf = (kind: RowKind, tool: PaletteTool): RowAction | undefined => {
  if (!allowed(kind, tool.operation)) return undefined
  const fields = fieldsOf(tool.inputSchema).filter(field => !field.confirm)
  const named = fields.find(field => field.key.length === 1 && kind.fields.includes(field.key[0] ?? '') && field.required && field.type === 'string')
  if (named === undefined) return undefined
  return {
    operation: tool.operation,
    field: named.key[0] ?? '',
    complete: fields.every(field => field === named || !field.required),
    readOnly: tool.readOnly,
  }
}

const rankOf = (kind: RowKind, action: RowAction) => {
  const primary = (kind.primary ?? []).indexOf(action.operation)
  if (primary !== -1) return primary
  return (kind.primary ?? []).length + (action.complete ? 0 : 1)
}

export const rowActions = (input: { readonly kind: RowKind; readonly tools: ReadonlyArray<PaletteTool> }): ReadonlyArray<RowAction> =>
  input.tools
    .flatMap(tool => {
      const action = actionOf(input.kind, tool)
      return action === undefined ? [] : [action]
    })
    .toSorted((left, right) => rankOf(input.kind, left) - rankOf(input.kind, right) || left.operation.localeCompare(right.operation))
