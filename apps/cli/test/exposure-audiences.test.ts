import { assert, describe, it } from '@effect/vitest'
import snapshot from './exposure-audiences.snapshot.json' with { type: 'json' }
import { expand } from './distributed-operations.ts'

/**
 * The four client audiences as sets, pinned while their ids move from the runtime's lists onto each operation's own
 * `exposure` (plans/work/composition-from-profiles.md wave 6, 6b). A move that drops, adds or regroups an id fails here:
 * changing the snapshot is a permission change, not a refactor.
 */
const audiences: ReadonlyArray<readonly [string, ReadonlyArray<string>]> = [
  ['@default', snapshot.default],
  ['@ui', snapshot.ui],
  ['@admin', snapshot.admin],
  ['@guest', snapshot.guest],
]

describe('the exposure audiences', () => {
  for (const [group, expected] of audiences)
    it(`${group} serves exactly the pinned operations`, () => {
      assert.deepStrictEqual([...new Set(expand([group]))].sort(), [...expected].sort())
    })

  it('serves plugin installs to @admin only', () => {
    assert.notInclude(expand(['@default', '@ui']), 'plugins.install')
    assert.includeMembers([...expand(['@default', '@admin'])], ['plugins.install', 'plugins.remove', 'plugins.revert', 'packs.install'])
  })

  it('serves the Profile tab reads to a full client and keeps switching profiles on @admin', () => {
    for (const operation of ['profiles.list', 'profiles.get']) {
      assert.notInclude(expand(['@default']), operation, `${operation} is a page read, not a @default client read`)
      assert.include(expand(['@default', '@ui']), operation, `the owner's page reads ${operation}`)
    }
    assert.notInclude(expand(['@default', '@ui']), 'profiles.use', 'profiles.use writes the installation: not a @ui write')
    assert.include(expand(['@admin']), 'profiles.use')
  })
})
