import { Effect, Schema, Stream } from 'effect'
import { contribute } from '../src/contribution.ts'
import { defineOperation } from '../src/operation.ts'
import { definePlugin } from '../src/plugin.ts'

const Thread = Schema.Struct({ id: Schema.String, title: Schema.String, project: Schema.String })
type Thread = typeof Thread.Type

export const threadsList = defineOperation({
  id: 'threads.list',
  kind: 'query',
  input: Schema.Struct({ project: Schema.String }),
  output: Schema.Array(Thread),
})

export const threadsWatch = defineOperation({
  id: 'threads.watch',
  kind: 'subscription',
  input: Schema.Struct({ project: Schema.String }),
  output: Schema.Array(Thread),
  onGenerationChange: 'restart',
})

export const threadsCreate = defineOperation({
  id: 'threads.create',
  kind: 'mutation',
  input: Schema.Struct({ title: Schema.String, project: Schema.String }),
  output: Thread,
})

export const toolsExecute = defineOperation({
  id: 'tools.execute',
  kind: 'mutation',
  input: Schema.Struct({ tool: Schema.String, args: Schema.String }),
  output: Schema.String,
  matchKey: input => input.tool,
})

const seed: ReadonlyArray<Thread> = [
  { id: 't1', title: 'Fix login', project: 'p1' },
  { id: 't2', title: 'Write docs', project: 'p1' },
  { id: 't3', title: 'Other', project: 'p2' },
]

/** First-party baseline: what a minimal installation ships. */
export const coreThreads = definePlugin({
  id: 'core-threads',
  version: '1.0.0',
  operations: [threadsList, threadsWatch, threadsCreate, toolsExecute],
  setup: Effect.sync(() => {
    const threads = [...seed]
    return [
      contribute(threadsList).impl({
        name: 'local',
        strength: 'default',
        run: input => Effect.sync(() => threads.filter(thread => thread.project === input.project)),
      }),
      contribute(threadsWatch).impl({
        name: 'local',
        strength: 'default',
        run: input => Stream.make(threads.filter(thread => thread.project === input.project)),
      }),
      contribute(threadsCreate).impl({
        name: 'local',
        strength: 'default',
        run: input =>
          Effect.sync(() => {
            const thread = { id: `t${threads.length + 1}`, ...input }
            threads.push(thread)
            return thread
          }),
      }),
      contribute(toolsExecute).impl({ name: 'local', strength: 'default', run: input => Effect.succeed(`ran ${input.tool}(${input.args})`) }),
    ]
  }),
})
