import { Command, Component } from '@effect/ui'
import { deviceStore } from '@notrecode/web-plugin/device-store'
import { Effect, Schema } from 'effect'

/**
 * What the thread list folded and opened on this device: its sections', projects' and extra groups' flips
 * (`ThreadList`'s `collapsed`) and the rows whose subagents are drawn under them. Device-local presentation state, kept
 * like the context column's folded cards (DSH keeps its sidebar's `collapsedSections` too), never the URL.
 */
const ListFolds = Schema.Struct({ collapsed: Schema.Array(Schema.String), expandedParents: Schema.Array(Schema.String) })
type ListFolds = typeof ListFolds.Type

const store = deviceStore('notrecode.thread-list.folds', ListFolds, { collapsed: [], expandedParents: [] })

export const readListFolds = (): ListFolds => store.read()

export const RememberListFolds = Command.make('RememberThreadListFolds', { args: { folds: ListFolds } }, ({ folds }) =>
  Effect.sync(() => store.write(folds)).pipe(Effect.as(Component.noop)),
)
