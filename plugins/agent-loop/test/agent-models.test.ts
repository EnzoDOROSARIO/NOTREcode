import { assert, describe, it } from '@effect/vitest'
import { Effect, Exit } from 'effect'
import { resolveSettings } from '../src/settings.ts'

/**
 * Owner round 51: "Why do we have a default model at all, and why can't I even see it?" The default agent's Models read
 * "The harness default model" while it ran on the installation's model, and any other agent that named none silently
 * ran on it too. Every agent names its own; the installation's model is only what a person's own start runs on when
 * nothing names one (plans/09-decisions.md, 2026-12-15).
 */
describe('agent models', () => {
  const settings = resolveSettings({
    defaultModel: 'opencode-go/deepseek-v4.1-flash',
    agents: [{ id: 'reviewer' }, { id: 'pinned', model: 'mistral/codestral-latest' }],
  })
  const agent = (id: string) => settings.agents.find(entry => entry.id === id)

  it("the default agent has no model of its own: the installation's model is a person's start", () => {
    assert.strictEqual(agent('default')?.model, undefined)
    assert.deepStrictEqual(settings.startRoute, { model: 'opencode-go/deepseek-v4.1-flash', account: null, effort: null })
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
