import { Schema } from 'effect'

/** The object a focused list row stands for (`RowKind`): what Mod+. and ⌘K open the palette's row actions on. */
export const RowObject = Schema.Struct({
  kind: Schema.String,
  id: Schema.String,
  /** The row's own name, for the palette's heading; empty when the row has no text. */
  label: Schema.String,
})
export type RowObject = typeof RowObject.Type
