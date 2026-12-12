import { assert, describe, it } from '@effect/vitest'
import { presentation } from '@notrecode/cli-plugin/presentation'
import { RunState } from '../src/contracts.ts'
import { RunStateIcons } from '../src/state-icons.ts'

describe('run state icons', () => {
  it('gives every run state one icon, the same in the CLI and the TUI', () => {
    const icons = Object.fromEntries(RunState.literals.map(state => [state, RunStateIcons.icon(state)]))
    assert.deepStrictEqual(icons, {
      queued: '○',
      running: '●',
      waitingApproval: '◐',
      waiting: '◐',
      paused: '◐',
      completed: '✓',
      failed: '✗',
      cancelled: '✗',
    })
    // Cancelled shares failed's cross but not its role: a stop someone asked for is not drawn as an error.
    assert.notStrictEqual(RunStateIcons.role('cancelled'), RunStateIcons.role('failed'))
    assert.notStrictEqual(RunStateIcons.role('queued'), RunStateIcons.role('cancelled'))
    for (const state of RunState.literals) {
      assert.strictEqual(RunStateIcons.label(state), presentation.statusLabel(RunStateIcons.role(state), { word: state }))
      assert.isTrue(RunStateIcons.label(state).startsWith(`${RunStateIcons.icon(state)} `), state)
    }
  })
})
