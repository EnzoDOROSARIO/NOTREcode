import { Schema } from 'effect'

/** The object a focused list row stands for (`RowKind`): what Mod+. and ⌘K open the palette's row actions on. */
export const RowObject = Schema.Struct({
  kind: Schema.String,
  id: Schema.String,
  /** The row's own name, for the palette's heading; empty when the row has no text. */
  label: Schema.String,
  /**
   * The object sits in its kind's archived state (a thread set aside): the actions page lists what applies to it — Unarchive
   * rather than Archive — and leaves the other one out (council 2026-12-14). Absent: the row's contributor did not say.
   */
  archived: Schema.optionalKey(Schema.Boolean),
})
export type RowObject = typeof RowObject.Type
