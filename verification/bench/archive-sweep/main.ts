/** Prints how long archiving `runs` finished runs holds up everything else, over three rounds. */
import * as NodeRuntime from '@effect/platform-node/NodeRuntime'
import * as NodeServices from '@effect/platform-node/NodeServices'
import { Console, Effect, Stdio } from 'effect'
import { measure } from './measure.ts'

const program = Effect.gen(function* () {
  const [asked] = yield* (yield* Stdio.Stdio).args
  const runs = Number(asked ?? 50)
  yield* Console.log(JSON.stringify(yield* measure({ runs, events: 400, rounds: 3 })))
})

program.pipe(Effect.provide(NodeServices.layer), NodeRuntime.runMain)
