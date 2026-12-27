import { defineOperation } from '@notrecode/kernel/operation'
import { StatusRows } from '@notrecode/runtime-contracts/status-rows'
import { Schema } from 'effect'
import { ReadError } from './follow-contracts.ts'

export const threadsAtWork = defineOperation({
  id: 'threads.atWork',
  kind: 'query',
  exposure: ['ui'],
  description:
    "The threads that work or wait on this server now, for the status bar's list: those asking for the person first, then working, in line for a slot and waiting, each by its title with what it does or waits for, since when, its model and account, a subagent under its parent when both are in one group; last the runs that belong to no thread. With `includeFailed`, the threads whose last turn failed and nobody answered yet come too, in a `failed` group of their own, since a folded sidebar has no thread list to say so. The same threads `threads.counts` counts as working, inLine and waiting. Read-only.",
  input: Schema.Struct({
    includeFailed: Schema.optionalKey(Schema.Boolean).annotate({
      description: 'Add the threads whose last turn failed, and nobody marked done or answered since, in a `failed` group.',
    }),
  }),
  output: StatusRows,
  error: ReadError,
})
