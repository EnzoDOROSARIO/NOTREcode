import { Schema } from 'effect'
import { JsonObject, PageCommandCall } from './status-items.ts'

/** One row of an item's list: a thing by its name, what it does now, since when, and what a press on it opens. */
export const StatusRow = Schema.Struct({
  id: Schema.String,
  title: Schema.String,
  /** What it does now, or what it waits for, in a few words. */
  detail: Schema.String,
  /** The moment `detail` ends on (`Quota spent, resumes` 14:05): the client writes it in the reader's clock. `null` when it names none. */
  at: Schema.NullOr(Schema.Number),
  /** When this state began, epoch milliseconds; `null` while unknown. */
  since: Schema.NullOr(Schema.Number),
  state: Schema.Literals(['asks', 'working', 'inLine', 'waiting', 'running']),
  /** The model at work, as `<provider>/<name>`, and its account's name; `''` when it has none. */
  model: Schema.String,
  account: Schema.String,
  /** How deep it sits under the rows before it, and the name of what started it (`''` for none). */
  depth: Schema.Number,
  parent: Schema.String,
  command: Schema.NullOr(PageCommandCall),
  /** The input of the item's `rows.action` for this row; absent or null: the row has no button. */
  act: Schema.optionalKey(Schema.NullOr(JsonObject)),
})
export type StatusRow = typeof StatusRow.Type

/** An item's rows in named groups, in the order to draw them; a `folded` group draws as one line until a person opens it. */
export const StatusRows = Schema.Struct({
  groups: Schema.Array(
    Schema.Struct({
      id: Schema.String,
      title: Schema.String,
      folded: Schema.Boolean,
      rows: Schema.Array(StatusRow),
      /** Opens what the group is about, its thread. */
      command: Schema.optionalKey(PageCommandCall),
    }),
  ),
})
export type StatusRows = typeof StatusRows.Type
