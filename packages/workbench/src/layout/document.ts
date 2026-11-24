import { Schema } from 'effect'
import { documentVersion, Panel, PanelId } from './schema.ts'
import { Layout } from './valid.ts'

export { documentVersion }

/**
 * What is persisted: the layout and each instance's own state (encoded by its kind's State Schema), under a version.
 * `decodeDocument` reads every version ever written and migrates it to the current one, so a stored layout survives
 * an upgrade; a document it cannot read is refused with a reason and the caller falls back to its default.
 */

export const WorkbenchDocument = Schema.Struct({
  version: Schema.Literal(documentVersion),
  layout: Layout,
  /** Per-instance state, keyed by panel id; a panel without an entry starts from its kind's `init`. */
  states: Schema.Record(PanelId, Schema.Json),
})
export type WorkbenchDocument = typeof WorkbenchDocument.Type

/**
 * Version 1: a flat tab list (the shape of a single tab strip, such as the dshfiles main-tabs or the first web shell),
 * with no split tree, floating groups or states. It migrates to one group holding those tabs.
 */
export const WorkbenchDocumentV1 = Schema.Struct({
  version: Schema.Literal(1),
  tabs: Schema.Array(Panel),
  active: Schema.NullOr(PanelId),
})
export type WorkbenchDocumentV1 = typeof WorkbenchDocumentV1.Type

export class WorkbenchDocumentInvalid extends Schema.TaggedError<WorkbenchDocumentInvalid>()('WorkbenchDocumentInvalid', {
  message: Schema.String,
  hint: Schema.String,
}) {}
