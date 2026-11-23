import * as NodeRuntime from '@effect/platform-node/NodeRuntime'
import * as NodeWS from '@effect/platform-node/NodeWS'
import { Console, Effect } from 'effect'
import { measureFanOut } from './src/fan-out.ts'

const subscribers = Number(process.argv[2] ?? 50)
const messages = Number(process.argv[3] ?? 500)

const program = Effect.gen(function* () {
  for (const agentShare of [0, 0.5]) {
    const result = yield* measureFanOut({ subscribers, messages, warmup: 50, agentShare })
    yield* Console.log(
      `subscribers=${result.subscribers} agents=${Math.round(subscribers * agentShare)} messages=${result.messages} samples=${result.samples} p50=${result.p50.toFixed(2)}ms p99=${result.p99.toFixed(2)}ms max=${result.max.toFixed(2)}ms`,
    )
  }
})

program.pipe(Effect.scoped, Effect.provide(NodeWS.layerWebSocketConstructor), NodeRuntime.runMain)
