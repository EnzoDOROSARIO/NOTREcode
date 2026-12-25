import { assert, describe, it } from '@effect/vitest'
import { SpentChildren } from '../src/spent-children.ts'

const now = 1_797_590_000_000
const minutes = (count: number) => now + count * 60_000
const ran = { agent: 'codex', model: 'gpt-6.3-astra' }

describe('what a child does whose program is spent', () => {
  it('waits out a reset less than 15 minutes away', () => {
    assert.isTrue(SpentChildren.resetsSoon(minutes(14), now))
    assert.isFalse(SpentChildren.resetsSoon(minutes(15), now))
    assert.isFalse(SpentChildren.resetsSoon(null, now))
  })

  it('tries another account of its own program before the list, and nothing twice', () => {
    assert.deepStrictEqual(SpentChildren.targets({ ran, list: ['codex/gpt-6.3-astra', 'claude-code/claude-opus-5-6'] }), [
      ran,
      { agent: 'claude-code', model: 'claude-opus-5-6' },
    ])
  })

  it('names the whole command for a terminal and for an agent', () => {
    const command = SpentChildren.command({ threadId: 'thread-1', to: { agent: 'claude-code', model: 'claude-opus-5-6' } })
    assert.include(command, 'notre threads handoff thread-1 --agent claude-code --model claude-opus-5-6 --mode continue')
    assert.include(command, '{"threadId":"thread-1","to":{"agent":"claude-code","model":"claude-opus-5-6"},"mode":"continue"}')
  })
})
