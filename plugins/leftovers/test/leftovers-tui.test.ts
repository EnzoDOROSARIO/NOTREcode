import { assert, describe, it } from '@effect/vitest'
import screen from '../src/tui/leftovers.ts'

/** The list the screen decodes: one removable item whose owner is gone, one removable, one blocked. */
const output = {
  items: [
    {
      id: 'owned:process/web',
      kind: 'owned',
      title: 'web',
      detail: 'a dev server',
      removable: true,
      blocker: null,
      ownerGone: true,
    },
    { id: 'run:r1', kind: 'run', title: 'agent run r1', detail: 'parked since then', removable: true, blocker: null, ownerGone: false },
    {
      id: 'workspace:t1',
      kind: 'workspace',
      title: 'thread workspace t1',
      detail: 'not yet removable',
      removable: false,
      blocker: 'Land its changes first.',
      ownerGone: false,
    },
  ],
  kinds: [{ kind: 'owned', state: 'ok', count: 1, message: null }],
}

describe('the leftovers TUI screen', () => {
  it('groups each item under whether its owner is gone, whether it can go, or why it is blocked', () => {
    const rows = screen.rows(output)
    assert.deepStrictEqual(
      rows.map(row => [row.key, row.section]),
      [
        ['owned:process/web', 'owner gone'],
        ['run:r1', 'removable'],
        ['workspace:t1', 'blocked'],
      ],
    )
    assert.include(rows[0]?.detail ?? '', 'its owner is gone')
    assert.include(rows[2]?.detail ?? '', 'Land its changes first.', 'the blocker is shown, not hidden')
  })

  it('removes the row the caller picked, with confirm: true and the row’s own id', () => {
    const rows = screen.rows(output)
    const remove = screen.actions.find(action => action.operation === 'leftovers.remove')
    assert.isDefined(remove)
    assert.isTrue(remove?.confirm, 'a destructive removal asks a second time')
    assert.deepStrictEqual(remove?.input(rows[1]!), { ids: ['run:r1'], confirm: true })
  })
})
