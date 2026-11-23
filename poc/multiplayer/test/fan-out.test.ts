import { NodeWS } from '@effect/platform-node'
import { assert, describe, it } from '@effect/vitest'
import { Console, Effect } from 'effect'
import { measureFanOut } from '../src/fan-out.ts'

describe('fan-out', () => {
  it.layer(NodeWS.layerWebSocketConstructor, { excludeTestServices: true })(it => {
    it.effect('every one of 50 subscribers receives every message', () =>
      Effect.gen(function* () {
        const result = yield* measureFanOut({ subscribers: 50, messages: 100, warmup: 10, agentShare: 0.5 })
        yield* Console.log(
          `fan-out 50 subscribers: p50=${result.p50.toFixed(2)}ms p99=${result.p99.toFixed(2)}ms max=${result.max.toFixed(2)}ms samples=${result.samples}`,
        )
        assert.strictEqual(result.samples, 50 * 100)
        assert.isBelow(result.p99, 1_000)
      }),
    )
  })
})
