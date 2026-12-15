import * as NodeSocket from '@effect/platform-node/NodeSocket'
import { assert, describe, it } from '@effect/vitest'
import { contribute } from '@notrecode/kernel/contribution'
import { OperationDenied } from '@notrecode/kernel/errors'
import { makeKernel } from '@notrecode/kernel/kernel'
import { Kernel } from '@notrecode/kernel/kernel-service'
import { defineOperation } from '@notrecode/kernel/operation'
import { definePlugin } from '@notrecode/kernel/plugin'
import { Effect, Schema } from 'effect'
import { connect } from '../src/client.ts'
import { type Authenticated, layerStaticTokens, serve } from '../src/index.ts'

/**
 * An operation declares itself owner-only (`ownerOnly: true`, ownership-round-2 S5): the installation's owner reaches it,
 * and no other credential does, even where a server's exposure lists it. Revealing a secret's value or setting the
 * approval mode is the owner's own decision; no plugin and no exposure edit hands it to a paired device or a guest.
 */

const reveal = defineOperation({
  id: 'fixture.reveal',
  kind: 'query',
  ownerOnly: true,
  input: Schema.Struct({}),
  output: Schema.Struct({ value: Schema.String }),
})

const plugin = definePlugin({
  id: 'owner-only-fixture',
  version: '1.0.0',
  operations: [reveal],
  setup: Effect.succeed([contribute(reveal).impl({ name: 'impl', run: () => Effect.succeed({ value: 'hunter2' }) })]),
})

const owner: Authenticated = { participant: { id: 'owner', kind: 'human' }, scope: {}, owner: true }
const device: Authenticated = { participant: { id: 'phone', kind: 'human' }, scope: {}, granted: new Set(['fixture.reveal']) }
const tokens = new Map([
  ['owner-token', owner],
  ['device-token', device],
])

describe('an owner-only operation', () => {
  it.layer(NodeSocket.layerWebSocketConstructor, { excludeTestServices: true })(it => {
    it.effect('answers the owner, and refuses any other credential even where the exposure lists it', () =>
      Effect.gen(function* () {
        const kernel = yield* makeKernel([plugin])
        const server = yield* serve({ expose: ['fixture.reveal'] }).pipe(Effect.provideService(Kernel, kernel), Effect.provide(layerStaticTokens(tokens)))
        const asOwner = yield* connect(server.wsUrl, { token: 'owner-token' })
        assert.strictEqual((yield* asOwner.invoke(reveal, {})).value, 'hunter2')
        const asDevice = yield* connect(server.wsUrl, { token: 'device-token' })
        const denied = yield* Effect.flip(asDevice.invoke(reveal, {}))
        assert.instanceOf(denied, OperationDenied)
        assert.include(denied.reason, 'not exposed', 'refused in the words of an unexposed operation: a caller learns nothing it did not know')
      }),
    )
  })
})
