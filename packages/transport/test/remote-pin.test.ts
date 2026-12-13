import * as NodeSocket from '@effect/platform-node/NodeSocket'
import { assert, describe, it } from '@effect/vitest'
import { contribute } from '@notrecode/kernel/contribution'
import { makeKernel } from '@notrecode/kernel/kernel'
import { Kernel, type PinRef } from '@notrecode/kernel/kernel-service'
import { defineOperation } from '@notrecode/kernel/operation'
import { definePlugin } from '@notrecode/kernel/plugin'
import { Effect, Layer, Schema } from 'effect'
import { connect } from '../src/client.ts'
import { type Authenticated, type Exposure, layerStaticTokens, serve } from '../src/index.ts'

const alice: Authenticated = { participant: { id: 'alice', kind: 'human' }, scope: { project: 'p1' } }
const tokens = new Map([['alice-token', alice]])

const exposed: Exposure = ['pin.answer']

const answer = defineOperation({ id: 'pin.answer', kind: 'query', input: Schema.Struct({}), output: Schema.String })

/** The same operation, plugged with one impl per version: only the generation an invocation picks can tell them apart. */
const behavior = (version: string) =>
  definePlugin({
    id: 'pin-behavior',
    version,
    operations: [answer],
    setup: Effect.succeed([contribute(answer).impl({ name: 'impl', run: () => Effect.succeed(`answered by ${version}`) })]),
  })

describe('a remote durable run pins its behavior', () => {
  it.layer(Layer.mergeAll(NodeSocket.layerWebSocketConstructor), { excludeTestServices: true })(it => {
    it.effect('a pin sent over the wire keeps its generation after a swap, and drifts like a local one', () =>
      Effect.gen(function* () {
        const kernel = yield* makeKernel([behavior('v1')])
        const server = yield* serve({ expose: exposed, port: 0 }).pipe(Effect.provideService(Kernel, kernel), Effect.provide(layerStaticTokens(tokens)))
        const client = yield* connect(server.wsUrl, { token: 'alice-token' })
        const held = yield* kernel.pin
        const pin: PinRef = { identity: held.identity, plugins: held.plugins }
        assert.strictEqual(yield* client.invoke(answer, {}, { pin }), 'answered by v1', 'the pinned generation serves the call')

        yield* kernel.reload([behavior('v2')])
        assert.strictEqual(yield* client.invoke(answer, {}), 'answered by v2', 'a call without a pin runs the current behavior')
        assert.strictEqual(yield* client.invoke(answer, {}, { pin }), 'answered by v1', 'a remote pin reaches the kernel: the pinned generation still answers')

        yield* held.release
        const drift = yield* Effect.flip(client.invoke(answer, {}, { pin }))
        assert.strictEqual(drift._tag, 'PlanDrift', 'a pin the server no longer holds is refused as the kernel refuses it')
      }),
    )
  })
})
