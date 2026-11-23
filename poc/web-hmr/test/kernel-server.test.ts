import * as NodeWS from '@effect/platform-node/NodeWS'
import { assert, describe, it } from '@effect/vitest'
import { defineOperation, makeKernel } from '@maocode/kernel'
import { Context, Effect, Layer, Schema, SubscriptionRef } from 'effect'
import { createThread, type Thread } from '../src/contracts.ts'
import { serveKernel } from '../src/kernel-server.ts'
import { makeThreadsPlugin } from '../src/threads-plugin.ts'
import { KernelClient, kernelClientLayer } from '../src/web/kernel-client.ts'

/** Contracts the server does not hold, so the browser client reaches each WireError case. */
const unknownOperation = defineOperation({ id: 'threads.nope', kind: 'query', input: Schema.Struct({}), output: Schema.Void })
const watchAsQuery = defineOperation({ id: 'threads.watch', kind: 'query', input: Schema.Struct({}), output: Schema.Void })
const createWithNumber = defineOperation({ id: 'threads.create', kind: 'mutation', input: Schema.Struct({ title: Schema.Number }), output: Schema.Void })

describe('kernel server', () => {
  it.live('dispatches by id through the kernel boundary and reports WireErrors by tag', () =>
    Effect.gen(function* () {
      const store = yield* SubscriptionRef.make<ReadonlyArray<Thread>>([])
      const kernel = yield* makeKernel([makeThreadsPlugin(store)])
      const { wsUrl } = yield* serveKernel({ kernel })
      const shape = Context.get(yield* Layer.build(kernelClientLayer(wsUrl)), KernelClient)
      assert.deepStrictEqual(yield* shape.invoke(createThread, { title: 'one' }), { id: 't1', title: 'one' })
      const tags = yield* Effect.forEach(
        [shape.invoke(unknownOperation, {}), shape.invoke(watchAsQuery, {}), shape.invoke(createWithNumber, { title: 1 })],
        call => Effect.map(Effect.flip(call), error => error.tag),
      )
      assert.deepStrictEqual(tags, ['ResolutionError', 'ResolutionError', 'InvalidInput'])
    }).pipe(Effect.scoped, Effect.provide(NodeWS.layerWebSocketConstructor)),
  )
})
