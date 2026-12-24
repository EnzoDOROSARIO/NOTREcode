import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { contribute } from '@notrecode/kernel/contribution'
import { layer } from '@notrecode/kernel/kernel'
import { Kernel } from '@notrecode/kernel/kernel-service'
import { defineOperation } from '@notrecode/kernel/operation'
import { definePlugin } from '@notrecode/kernel/plugin'
import { AwaitedResult } from '@notrecode/runtime-contracts/awaited-result'
import { SqlitePlatform } from '@notrecode/storage/platform-sqlite'
import { Effect, Layer, Schema } from 'effect'
import { codeRun } from '../src/contracts.ts'
import { approvals, codemode } from './harness.ts'

const probeAwaited = defineOperation({
  id: 'probe.awaited',
  kind: 'query',
  description: "Says whether the caller's next step reads this call's result.",
  input: Schema.Struct({}),
  output: Schema.Struct({ awaited: Schema.Boolean }),
})

const probe = definePlugin({
  id: 'awaited-probe',
  version: '1.0.0',
  operations: [probeAwaited],
  setup: Effect.succeed([
    contribute(probeAwaited).impl({ name: 'probe', strength: 'default', run: () => Effect.map(Effect.service(AwaitedResult), awaited => ({ awaited })) }),
  ]),
})

const kernelLayer = layer([codemode(), probe], { approvalIssuer: approvals, approvalIssuers: ['codemode'] }).pipe(
  Layer.provide(Layer.mergeAll(SqlitePlatform.node({ filename: ':memory:' }), NodeServices.layer)),
  Layer.orDie,
)

describe('a call of a program', () => {
  it.live(
    'says its result is awaited, so a build is not moved to the background under the step after it; a direct call does not',
    () =>
      Effect.gen(function* () {
        const kernel = yield* Kernel
        assert.deepStrictEqual(yield* kernel.invoke(probeAwaited, {}), { awaited: false })
        const ran = yield* kernel.invoke(codeRun, { code: 'return await api.probe.awaited({})' })
        assert.include(JSON.stringify(ran), '"awaited":true')
      }).pipe(Effect.provide(kernelLayer)),
    // One `node --permission` child, slow to start on a loaded machine.
    20_000,
  )
})
