import { fieldsOf } from '@notrecode/runtime-contracts/schema-fields'
import type { RowKind } from '@notrecode/runtime-contracts/ui'
import type { PaletteTool } from './palette-tools.ts'

/**
 * A row's actions (Raycast's action panel): the kind's curated `rowActions`, in their order, kept to the exposed
 * operations whose input takes one of the kind's `fields` as a required top-level text. The same field derivation the
 * CLI's flags and the palette's forms use (`fieldsOf`), so a form opened from here fills the field the match named.
 */

export interface RowAction {
  readonly operation: string
  /** The input key the row's id fills (`thread`, `threadId`), which the palette's form value is keyed by. */
  readonly field: string
  /** No other required field: the form opens complete, one more Enter runs it. */
  readonly complete: boolean
  readonly readOnly: boolean
}

const actionOf = (kind: RowKind, tool: PaletteTool): RowAction | undefined => {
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

export const rowActions = (input: { readonly kind: RowKind; readonly tools: ReadonlyArray<PaletteTool> }): ReadonlyArray<RowAction> => {
  const byOperation = new Map(input.tools.map(tool => [tool.operation, tool]))
  return input.kind.rowActions.flatMap(operation => {
    const tool = byOperation.get(operation)
    const action = tool === undefined ? undefined : actionOf(input.kind, tool)
    return action === undefined ? [] : [action]
  })
}
