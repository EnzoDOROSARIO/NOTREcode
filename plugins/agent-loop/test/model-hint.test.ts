import { assert, describe, it } from '@effect/vitest'
import { Effect } from 'effect'
import { resolveSettings } from '../src/settings.ts'

/**
 * A fresh installation with no model account: a turn answers through the offline demo (see the agent loop's own test),
 * so `AgentModelMissing` is what a kernel without `models.recommend` leaves. The hint is the one place that failure can
 * guide a newcomer, so it names the setup step and the setting, not the config schema.
 */
describe('a run with no model', () => {
  it.effect('says which command connects a model', () =>
    Effect.gen(function* () {
      const settings = resolveSettings({})
      const agent = yield* settings.agent(undefined)
      const missing = yield* Effect.flip(settings.modelFor(agent, undefined))
      assert.strictEqual(missing._tag, 'AgentModelMissing')
      assert.include(missing.hint, '`notre setup`')
      assert.include(missing.hint, '`notre config set agent-loop.defaultModel')
      assert.include(missing.hint, '`notre models list`')
    }),
  )
})
