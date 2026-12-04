import { assert, describe, it } from '@effect/vitest'
import { presentation } from '@maocode/cli-plugin/presentation'
import { RunState } from '../src/contracts.ts'
import { RunStateIcons } from '../src/state-icons.ts'

describe('run state icons', () => {
  it('gives every run state one icon, the same in the CLI and the TUI', () => {
    const icons = Object.fromEntries(RunState.literals.map(state => [state, RunStateIcons.icon(state)]))
    assert.deepStrictEqual(icons, {
      queued: '·',
      running: '●',
      waitingApproval: '◐',
      waiting: '◐',
      paused: '◐',
      completed: '✓',
      failed: '✗',
      cancelled: '·',
    })
    for (const state of RunState.literals) {
      assert.strictEqual(RunStateIcons.label(state), presentation.statusLabel(RunStateIcons.role(state), { word: state }))
      assert.isTrue(RunStateIcons.label(state).startsWith(`${RunStateIcons.icon(state)} `), state)
    }
  })
})
