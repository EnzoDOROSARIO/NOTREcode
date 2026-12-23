import { contribute } from '@notrecode/kernel/contribution'
import { defineOperation } from '@notrecode/kernel/operation'
import { definePlugin } from '@notrecode/kernel/plugin'
import { exposeTools } from '@notrecode/runtime-contracts/exposure'
import { Effect, Schema } from 'effect'

const journalRead = defineOperation({
  id: 'journal.read',
  kind: 'query',
  description: 'How often this server ran a read.',
  input: Schema.Struct({}),
  output: Schema.String,
})
const journalWrite = defineOperation({
  id: 'journal.write',
  kind: 'mutation',
  description: 'Write one line. Runs only when the user asked.',
  input: Schema.Struct({}),
  output: Schema.String,
})

/** One tool that reads and one that changes something, each running the effect the test gives it. */
export const journalPlugin = (options: { readonly read: Effect.Effect<string>; readonly write: Effect.Effect<string> }) =>
  definePlugin({
    id: 'journal',
    version: '1.0.0',
    operations: [journalRead, journalWrite],
    setup: Effect.succeed([
      contribute(journalRead).impl({ name: 'test', run: () => options.read }),
      contribute(journalWrite).impl({ name: 'test', run: () => options.write }),
      exposeTools({
        name: 'journal',
        entries: [
          { _tag: 'Tool', operation: 'journal.read' },
          { _tag: 'Tool', operation: 'journal.write' },
        ],
      }),
    ]),
  })
