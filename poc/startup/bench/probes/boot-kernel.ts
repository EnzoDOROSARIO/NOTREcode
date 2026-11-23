import { makeKernel } from '@maocode/kernel'
import { Effect } from 'effect'
import { nodeSqlite } from '../../src/sqlite-node.ts'
import { makeThreadsPlugin } from '../../src/threads-plugin.ts'

await Effect.runPromise(Effect.scoped(makeKernel([makeThreadsPlugin({ databasePath: ':memory:', sqlite: nodeSqlite })])))
