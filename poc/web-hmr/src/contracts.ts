import { defineOperation } from '@maocode/kernel'
import { Schema } from 'effect'

export const Thread = Schema.Struct({ id: Schema.String, title: Schema.String })
export type Thread = typeof Thread.Type

export const createThread = defineOperation({
  id: 'threads.create',
  kind: 'mutation',
  description: 'Creates a thread. Runs only when the user asked for a new thread.',
  input: Schema.Struct({ title: Schema.String }),
  output: Thread,
})

export const watchThreads = defineOperation({
  id: 'threads.watch',
  kind: 'subscription',
  description: 'Every thread, re-emitted after each change.',
  input: Schema.Struct({}),
  output: Schema.Array(Thread),
  onGenerationChange: 'restart',
})
