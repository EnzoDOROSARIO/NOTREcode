import * as NodeWS from '@effect/platform-node/NodeWS'
import { assert, describe, it } from '@effect/vitest'
import { Effect } from 'effect'
import { measureFanOut } from '../src/fan-out.ts'

// Correctness only: latency at 50 subscribers is measured by fan-out-bench.ts.
describe('fan-out', () => {
  it.layer(NodeWS.layerWebSocketConstructor, { excludeTestServices: true })(it => {
    it.effect('every subscriber, human or agent, receives every message', () =>
      Effect.gen(function* () {
        const result = yield* measureFanOut({ subscribers: 4, messages: 5, warmup: 0, agentShare: 0.5 })
        assert.strictEqual(result.samples, 4 * 5)
      }),
    )
  })
})
