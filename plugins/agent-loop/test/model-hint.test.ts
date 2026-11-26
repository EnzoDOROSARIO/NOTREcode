import { assert, describe, it } from '@effect/vitest'
import { Effect } from 'effect'
import { resolveSettings } from '../src/settings.ts'

/**
 * A fresh installation with no model account: the first `mao -p hi` fails with `AgentModelMissing`. The hint is the one
 * place that failure can guide a newcomer, so it names the setup step and the setting, not the config schema.
 */
describe('a run with no model', () => {
  it.effect('says which command connects a model', () =>
    Effect.gen(function* () {
      const settings = resolveSettings({})
      const agent = yield* settings.agent(undefined)
      const missing = yield* Effect.flip(settings.modelFor(agent, undefined))
      assert.strictEqual(missing._tag, 'AgentModelMissing')
      assert.include(missing.hint, '`mao setup`')
      assert.include(missing.hint, '`mao config set agent-loop.defaultModel')
      assert.include(missing.hint, '`mao models list`')
    }),
  )
})
