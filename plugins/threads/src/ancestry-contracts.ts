import { defineOperation } from '@notrecode/kernel/operation'
import { Schema } from 'effect'
import { ReadError } from './contracts.ts'

/**
 * The threads one was made from, nearest first, by the parent edges `threads.tree` draws. For a rule that must hold on
 * every level (the approval mode), so it hides no thread from its caller: it is internal, and names ids and projects only.
 * A recorded parent that is gone still counts, as the last one, with no project.
 */
export const threadsAncestry = defineOperation({
  id: 'threads.ancestry',
  kind: 'query',
  description: 'Internal to the approval mode: the threads a thread was made from, nearest first, with their projects. Not exposed. Read-only.',
  input: Schema.Struct({ threadId: Schema.String }),
  output: Schema.Struct({ ancestors: Schema.Array(Schema.Struct({ threadId: Schema.String, project: Schema.NullOr(Schema.String) })) }),
  error: ReadError,
})
