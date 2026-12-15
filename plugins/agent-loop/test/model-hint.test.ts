import { assert, describe, it } from '@effect/vitest'
import { Effect } from 'effect'
import { resolveSettings } from '../src/settings.ts'

/**
 * The loop's own agent names no model, and no turn starts on a default (plans/09-decisions.md): a caller that names
 * that agent with no model gets `AgentModelMissing`. The hint is the one place that failure can guide a newcomer, so it
 * names the setup step and the picker, not the config schema.
 */
describe('a run with no model', () => {
  it.effect('says which command connects a model', () =>
    Effect.gen(function* () {
      const settings = resolveSettings({})
      const agent = yield* settings.agent(undefined)
      const missing = yield* Effect.flip(settings.modelFor(agent, undefined))
      assert.strictEqual(missing._tag, 'AgentModelMissing')
      assert.include(missing.hint, '`notre setup`')
      assert.include(missing.hint, 'model picker')
      assert.include(missing.hint, '`notre models list`')
    }),
  )
})
