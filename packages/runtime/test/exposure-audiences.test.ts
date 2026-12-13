import { assert, describe, it } from '@effect/vitest'
import { exposureOf } from '../src/index.ts'
import snapshot from './exposure-audiences.snapshot.json' with { type: 'json' }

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
      assert.deepStrictEqual([...new Set(exposureOf([group]))].sort(), [...expected].sort())
    })
})
