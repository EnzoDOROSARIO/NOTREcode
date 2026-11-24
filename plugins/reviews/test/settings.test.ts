import { assert, describe, it } from '@effect/vitest'
import { resolveMode } from '../src/index.ts'

const run = (overrides: Partial<Parameters<typeof resolveMode>[1]> = {}): Parameters<typeof resolveMode>[1] => ({
  threadMode: undefined,
  agent: 'coder',
  startedBy: { id: 'local', kind: 'human' },
  project: '/repo',
  ...overrides,
})

describe('review mode resolution', () => {
  const settings = {
    mode: 'off' as const,
    agents: { coder: 'human' as const },
    projects: { '/repo': 'agent' as const },
    triggers: { '*': 'agent-then-human' as const, nightly: 'agent' as const },
    delegated: 'agent' as const,
  }

  it('the thread setting wins, then trigger, delegation, agent, project, default', () => {
    assert.strictEqual(resolveMode(settings, run({ threadMode: 'off' })), 'off')
    assert.strictEqual(resolveMode(settings, run({ startedBy: { id: 'trigger:nightly', kind: 'automation' } })), 'agent')
    assert.strictEqual(resolveMode(settings, run({ startedBy: { id: 'trigger:other', kind: 'automation' } })), 'agent-then-human')
    assert.strictEqual(resolveMode(settings, run({ startedBy: { id: 'agent:lead', kind: 'agent' } })), 'agent', 'a delegated child')
    assert.strictEqual(resolveMode(settings, run()), 'human', 'the agent rule')
    assert.strictEqual(resolveMode(settings, run({ agent: 'other' })), 'agent', 'the project rule')
    assert.strictEqual(resolveMode(settings, run({ agent: 'other', project: null })), 'off')
  })

  it('every gate is off with no configuration', () => {
    assert.strictEqual(resolveMode({}, run({ startedBy: { id: 'trigger:x', kind: 'automation' } })), 'off')
  })
})
