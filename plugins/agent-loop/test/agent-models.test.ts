import { assert, describe, it } from '@effect/vitest'
import { Effect, Exit } from 'effect'
import { resolveSettings } from '../src/settings.ts'

/**
 * Owner round 51: "Why do we have a default model at all, and why can't I even see it?" The default agent's Models read
 * "The harness default model" while it ran on the installation's model, and any other agent that named none silently
 * ran on it too. The installation's model is the default agent's own, shown as such; every other agent names its own.
 */
describe('agent models', () => {
  const settings = resolveSettings({
    defaultModel: 'opencode-go/deepseek-v4.1-flash',
    agents: [{ id: 'reviewer' }, { id: 'pinned', model: 'mistral/codestral-latest' }],
  })
  const agent = (id: string) => settings.agents.find(entry => entry.id === id)

  it('the default agent runs on the installation model as its own, with its fallbacks', () => {
    assert.strictEqual(agent('default')?.model, 'opencode-go/deepseek-v4.1-flash')
  })

  it('another agent runs only on the model it names, never on an invisible default', () => {
    assert.strictEqual(agent('pinned')?.model, 'mistral/codestral-latest')
    assert.strictEqual(agent('reviewer')?.model, undefined)
    const reviewer = agent('reviewer')
    assert(reviewer !== undefined)
    const exit = Effect.runSyncExit(settings.modelFor(reviewer, undefined))
    assert(Exit.isFailure(exit))
    assert.include(JSON.stringify(exit.cause), 'Pick a model for @reviewer')
  })
})
