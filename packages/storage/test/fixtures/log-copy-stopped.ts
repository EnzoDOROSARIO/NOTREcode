import * as NodeRuntime from '@effect/platform-node/NodeRuntime'
import { Console, Effect, Layer, Ref, Schedule } from 'effect'
import { runLogCopier } from '../../src/log-copier.ts'
import { SqlitePlatform } from '../../src/platform-sqlite.ts'

const filename = process.argv[2] ?? ''

/** Prints every 50 ms who copies the log: nobody yet (`starting`), the `thread`, or why the thread was given up. */
const watch = Effect.gen(function* () {
  yield* Layer.build(SqlitePlatform.node({ filename, copyLogEvery: '1 hour' }))
  const copies = yield* Ref.make('starting')
  yield* runLogCopier({ filename, every: '50 millis', silence: '300 millis', onReady: Ref.set(copies, 'thread') }).pipe(
    Effect.flatMap(why => Ref.set(copies, why)),
    Effect.forkScoped,
  )
  yield* Ref.get(copies).pipe(Effect.flatMap(Console.log), Effect.repeat(Schedule.spaced('50 millis')))
}).pipe(Effect.scoped)

NodeRuntime.runMain(watch)
