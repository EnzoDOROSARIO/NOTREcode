/** Prints what a tool call costs along a turn of `calls` calls (four journal events each). */
import * as NodeRuntime from '@effect/platform-node/NodeRuntime'
import * as NodeServices from '@effect/platform-node/NodeServices'
import { Console, Effect, Stdio } from 'effect'
import { measure } from './measure.ts'

const program = Effect.gen(function* () {
  const [asked] = yield* (yield* Stdio.Stdio).args
  const calls = Number(asked ?? 1000)
  yield* Console.log(JSON.stringify(yield* measure({ calls })))
})

program.pipe(Effect.provide(NodeServices.layer), NodeRuntime.runMain)
