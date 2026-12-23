import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { contribute } from '@notrecode/kernel/contribution'
import { withInvocation } from '@notrecode/kernel/invocation'
import { makeKernel } from '@notrecode/kernel/kernel'
import { definePlugin } from '@notrecode/kernel/plugin'
import { human } from '@notrecode/kernel-test/invocation'
import { toolsExposed } from '@notrecode/runtime-contracts/exposure'
import { SqlitePlatform } from '@notrecode/storage/platform-sqlite'
import { Effect, Layer, Queue } from 'effect'
import type { AssistDelivery } from '../src/contracts.ts'
import { assistDeliver } from '../src/contracts.ts'
import { assistInvitePlugin } from '../src/invite-plugin.ts'

const delivery = (invite: string): AssistDelivery => ({
  invite,
  link: 'https://app.notrecode.test/#relay=wss%3A%2F%2Frelay.test&rv=rv_1&did=did%3Akey%3AzHost&pid=pair_1&sk=secret',
  scope: 'read',
  minutes: 30,
  tools: [
    {
      operation: 'fs.read',
      description: 'Read a file',
      inputSchema: { type: 'object', properties: { path: { type: 'string' } } },
      readOnly: true,
      destructive: false,
    },
  ],
})

const local = human('local', { correlationId: 'local' })
const host = human('did:key:zHostDevice', { correlationId: 'host' })

/** The `tools.exposed` base the mcp plugin provides, so the exposure mark loads without it. */
const exposureBase = definePlugin({
  id: 'exposure-base',
  version: '1.0.0',
  operations: [toolsExposed],
  setup: Effect.succeed([contribute(toolsExposed).impl({ name: 'base', strength: 'default', run: () => Effect.succeed([]) })]),
})

const kernelWith = (deliveries: Queue.Queue<AssistDelivery>) =>
  makeKernel([exposureBase, assistInvitePlugin({ deliveries })]).pipe(
    Effect.provide(Layer.mergeAll(SqlitePlatform.node({ filename: ':memory:' }), NodeServices.layer)),
  )

describe('assist.deliver: who may hand a host’s pairing to the helper', () => {
  it.effect('refuses a local caller, accepts the paired host once, and refuses a second delivery for the same invite', () =>
    Effect.gen(function* () {
      const deliveries = yield* Queue.unbounded<AssistDelivery>()
      const kernel = yield* kernelWith(deliveries)
      const denied = yield* Effect.flip(withInvocation(local)(kernel.invoke(assistDeliver, delivery('inv_1'))))
      assert.strictEqual(denied._tag, 'OperationDenied')
      assert.include(JSON.stringify(denied), 'paired host')
      assert.strictEqual(yield* Queue.size(deliveries), 0, 'a refused delivery never reaches the waiting command')

      const accepted = yield* withInvocation(host)(kernel.invoke(assistDeliver, delivery('inv_1')))
      assert.isTrue(accepted.accepted)
      assert.strictEqual((yield* Queue.take(deliveries)).invite, 'inv_1')

      const again = yield* Effect.flip(withInvocation(host)(kernel.invoke(assistDeliver, delivery('inv_1'))))
      assert.strictEqual(again._tag, 'AssistDeliverRefused')
      assert.include(JSON.stringify(again), 'single use')
    }),
  )
})
