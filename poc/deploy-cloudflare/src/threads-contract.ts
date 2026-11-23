import { defineOperation } from '@maocode/kernel'
import { Schema } from 'effect'

export const Thread = Schema.Struct({
  id: Schema.String,
  title: Schema.String,
  project: Schema.String,
  createdAt: Schema.Number,
})
export type Thread = typeof Thread.Type

export class StorageFailure extends Schema.TaggedError<StorageFailure>()('StorageFailure', {
  adapter: Schema.String,
  message: Schema.String,
}) {}

export const threadsCreate = defineOperation({
  id: 'threads.create',
  kind: 'mutation',
  description: 'Create a thread in a project. Runs only when the user asked.',
  input: Schema.Struct({ title: Schema.String, project: Schema.String }),
  output: Thread,
  error: StorageFailure,
})

export const threadsList = defineOperation({
  id: 'threads.list',
  kind: 'query',
  description: 'List the threads of a project, oldest first.',
  input: Schema.Struct({ project: Schema.String }),
  output: Schema.Array(Thread),
  error: StorageFailure,
})
