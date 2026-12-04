import { describe, expect, it } from '@effect/vitest'
import { backlogGet, backlogMove } from '@maocode/backlog/contracts'
import { backlogItemRowKind } from '@maocode/backlog/ui-metadata'
import { inboxGet } from '@maocode/inbox/contracts'
import type { AnyOperation } from '@maocode/kernel'
import { pluginsInfo, pluginsUpdate } from '@maocode/plugin-manager/contracts'
import { pluginRowKind } from '@maocode/plugin-manager/ui-metadata'
import { runsCancel, runsRetry } from '@maocode/runs/contracts'
import { runRowKind } from '@maocode/runs/ui-metadata'
import { threadsArchive, threadsFork, threadsRename } from '@maocode/threads/contracts'
import { threadRowKind } from '@maocode/threads/ui-metadata'
import { Schema } from 'effect'
import type { PaletteTool } from '../src/web/views/palette-tools.ts'
import { rowActions } from '../src/web/views/row-actions.ts'

/**
 * The op-to-kind matching behind a row's action panel (Mod+. on a focused row): the real operation contracts, described
 * as `tools.list` describes them, against the row kinds the owning plugins declare.
 */

const toJson = Schema.decodeUnknownSync(Schema.Json)

/** One operation as `tools.list` lists it: its input as the JSON Schema `mao ops describe` prints. */
const described = (operation: AnyOperation): PaletteTool => {
  const document = Schema.toJsonSchemaDocument(operation.input)
  const definitions = Object.keys(document.definitions).length === 0 ? {} : { $defs: document.definitions }
  return {
    operation: operation.id,
    kind: operation.kind === 'query' ? 'query' : 'mutation',
    description: operation.description ?? operation.id,
    readOnly: operation.kind === 'query',
    destructive: false,
    inputSchema: toJson({ ...document.schema, ...definitions }),
    outputSchema: {},
  }
}

const tools = [threadsRename, inboxGet, runsRetry, threadsFork, backlogMove, pluginsUpdate, runsCancel, backlogGet, threadsArchive, pluginsInfo].map(described)

describe('row actions', () => {
  it('a thread row lists Archive then Fork, each by the field its own input names the thread', () => {
    expect(rowActions({ kind: threadRowKind, tools })).toEqual([
      { operation: 'threads.archive', field: 'thread', complete: true, readOnly: false },
      { operation: 'threads.fork', field: 'threadId', complete: true, readOnly: false },
      // Rename needs a title too: listed after the operations the id alone completes.
      { operation: 'threads.rename', field: 'thread', complete: false, readOnly: false },
    ])
  })

  it('a run row lists the operations that take a runId, its primary ones first', () => {
    expect(rowActions({ kind: runRowKind, tools }).map(action => action.operation)).toEqual(['runs.cancel', 'runs.retry'])
  })

  it('a generic id field matches only the operations the kind allows', () => {
    // `inbox.get` takes a required `id` too: the backlog's kind keeps to `backlog.*`.
    expect(rowActions({ kind: backlogItemRowKind, tools }).map(action => action.operation)).toEqual(['backlog.get', 'backlog.move'])
    // `plugins.update` names a plugin only optionally (no id updates them all): not an action on one plugin.
    expect(rowActions({ kind: pluginRowKind, tools }).map(action => action.operation)).toEqual(['plugins.info'])
  })

  it('a kind no exposed operation takes has no actions', () => {
    expect(rowActions({ kind: { ...threadRowKind, fields: ['sessionId'] }, tools })).toEqual([])
  })
})
