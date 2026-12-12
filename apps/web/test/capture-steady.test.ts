import { assert, describe, it } from '@effect/vitest'
import { steadyText } from './capture-steady.ts'

/**
 * The Runs panel a proofs capture took twice a minute apart differed in `2m` / `3m`, `987ms` / `1042ms` and its run id:
 * every character a run mints reads the same on both, and the words around it are left alone.
 */
describe('a capture’s steady text', () => {
  it('fixes the ages, durations, clock times and ids a run shows, in their own shape', () => {
    assert.strictEqual(steadyText('2m'), '1m')
    assert.strictEqual(steadyText('2m ago'), '1m ago')
    assert.strictEqual(steadyText('12d ago'), '1d ago')
    assert.strictEqual(steadyText('11m'), steadyText('1m'), 'an age that grew a digit reads the same')
    assert.strictEqual(steadyText('connected 12s'), 'connected 1s')
    assert.strictEqual(steadyText('987ms'), '1ms')
    assert.strictEqual(steadyText('1042ms'), steadyText('987ms'))
    assert.strictEqual(steadyText('1.25 s'), '1.1 s')
    assert.strictEqual(steadyText('Captured 04:12:59'), 'Captured 11:11:11')
    assert.strictEqual(steadyText('2026-12-06T03:51:39Z'), '1111-11-11T11:11:11Z')
    assert.strictEqual(steadyText('agent.turn bf87168f'), 'agent.turn a1b2c3d4')
    assert.strictEqual(steadyText('80061006'), steadyText('75068dee'), 'an id chip reads the same whatever its characters, letters or not')
    assert.strictEqual(steadyText('system-prompt.md 2026-12-06'), 'system-prompt.md 1111-11-11')
    assert.strictEqual(steadyText('thread 3f2c9a1e-0b7d-4c1a-9e0f-1a2b3c4d5e6f'), 'thread a1b2c3d4-e5f6-a1b2-c3d4-a1b2c3d4e5f6')
    assert.strictEqual(steadyText('bce1034e-9fe6-4109-a69d-c9776139d731'), steadyText('5709644d-3997-4c1f-9833-a30ca7bfbb07'))
  })

  it('replaces a literal the run chose, such as its scratch directory, with its stand-in', () => {
    assert.strictEqual(
      steadyText('/tmp/notrecode-verify-DXnQHd/user/.claude/projects', [['/tmp/notrecode-verify-DXnQHd', '<scratch>']]),
      '<scratch>/user/.claude/projects',
    )
  })

  it('leaves counts, labels and words that only look like hex alone', () => {
    assert.strictEqual(steadyText('Runs 1'), 'Runs 1')
    assert.strictEqual(steadyText('Update · 10'), 'Update · 10')
    assert.strictEqual(steadyText('8 h'), '8 h')
    assert.strictEqual(steadyText('defaced accede'), 'defaced accede')
    assert.strictEqual(steadyText('proofs: a scripted turn for thread-scoped views'), 'proofs: a scripted turn for thread-scoped views')
  })
})
