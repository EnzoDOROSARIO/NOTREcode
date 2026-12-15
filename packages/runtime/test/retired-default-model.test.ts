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

/**
 * Owner 2026-12-15: "there shouldn't be an agent without a model". A native agent saved before a model was required is
 * given `opencode-go/deepseek-v4.1-flash` when the installation loads; a harness's agent and `default` keep theirs.
 */
describe('a saved agent with no model', () => {
  it.effect('is given opencode-go/deepseek-v4.1-flash, and an agent with a model, a harness or the default one is kept', () =>
    Effect.gen(function* () {
      const agents = [
        { id: 'default' },
        { id: 'reviewer', instructions: 'Review.' },
        { id: 'coder', model: 'mistral/codestral-latest' },
        { id: 'cli', harness: 'codex' },
      ]
      const store = yield* ConfigStores.memory([[installation, loopConfig({ agents })]])
      const loaded = yield* loadInstallation({ home: '/nowhere', store })
      assert.deepStrictEqual(
        loaded.raw,
        loopConfig({
          agents: [
            { id: 'default' },
            { id: 'reviewer', instructions: 'Review.', model: 'opencode-go/deepseek-v4.1-flash' },
            { id: 'coder', model: 'mistral/codestral-latest' },
            { id: 'cli', harness: 'codex' },
          ],
        }),
      )
      assert.deepStrictEqual(Option.getOrUndefined(yield* store.read(installation)), loaded.raw)
    }).pipe(Effect.provide(NodeServices.layer)),
  )
})
