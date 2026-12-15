import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import type { JsonObject } from '@notrecode/runtime-contracts/services'
import { Effect, Option } from 'effect'
import { ConfigStores, loadInstallation } from '../src/index.ts'

const installation = { scope: 'installation' } as const
const loopConfig = (config: JsonObject): JsonObject => ({ plugins: { builtin: { 'agent-loop': { config } } } })

/**
 * Owner 2026-12-15: "Use for new threads" is one setting, `agent-loop.modelRoute`. An installation saved before it still
 * holds `agent-loop.defaultModel`: loading it moves that model into the route when none is set, and drops the key.
 */
describe('the retired agent-loop.defaultModel', () => {
  it.effect('moves into agent-loop.modelRoute when no route is set, and the key is gone from the stored document', () =>
    Effect.gen(function* () {
      const store = yield* ConfigStores.memory([[installation, loopConfig({ defaultModel: 'opencode-go/deepseek-v4.1-flash', maxSteps: 7 })]])
      const loaded = yield* loadInstallation({ home: '/nowhere', store })
      assert.deepStrictEqual(loaded.raw, loopConfig({ maxSteps: 7, modelRoute: { model: 'opencode-go/deepseek-v4.1-flash', account: null, effort: null } }))
      assert.deepStrictEqual(Option.getOrUndefined(yield* store.read(installation)), loaded.raw)
    }).pipe(Effect.provide(NodeServices.layer)),
  )

  it.effect('is dropped without touching a route already set', () =>
    Effect.gen(function* () {
      const route = { model: 'mistral/codestral-latest', account: 'mistral-1', effort: 'low' }
      const store = yield* ConfigStores.memory([[installation, loopConfig({ defaultModel: 'opencode-go/deepseek-v4.1-flash', modelRoute: route })]])
      assert.deepStrictEqual((yield* loadInstallation({ home: '/nowhere', store })).raw, loopConfig({ modelRoute: route }))
    }).pipe(Effect.provide(NodeServices.layer)),
  )
})
