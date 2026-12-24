/** Prints what one count of the thread list costs with `threads` open threads and `runs` runs. */
import * as NodeRuntime from '@effect/platform-node/NodeRuntime'
import * as NodeServices from '@effect/platform-node/NodeServices'
import { Console, Effect, Stdio } from 'effect'
import { measure } from './measure.ts'

const program = Effect.gen(function* () {
  const [threads, runs] = yield* (yield* Stdio.Stdio).args
  yield* Console.log(JSON.stringify(yield* measure({ threads: Number(threads ?? 535), runs: Number(runs ?? 14_700), asks: 40 })))
})

program.pipe(Effect.provide(NodeServices.layer), NodeRuntime.runMain)
