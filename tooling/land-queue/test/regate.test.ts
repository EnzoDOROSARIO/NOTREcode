import { describe } from '@effect/vitest'

import { stubParts } from './stub-parts.ts'

/** The scoped re-gate of `land-git.sh` (`LAND_REGATE=1`): `gates()` on a fake checkout, the planner's answer canned. */
describe.concurrent('regate', () => {
  stubParts('./regate-stub.sh', {
    'runs every step and asks for no plan by default': { part: 'off', checks: 2 },
    'runs only the red step when the line did not change': { part: 'rebase', checks: 4 },
    'runs a green lint or fmt the fix touched on its files only': { part: 'scoped', checks: 3 },
    "adds the files a line's previous refusal saw fail to the floor of any batch": { part: 'batch', checks: 4 },
    'adds nothing for a missing or unreadable record, and says so': { part: 'record', checks: 3 },
    "clears a pushed line's record, and records the red and the untested steps": { part: 'refusal', checks: 2 },
  })
})
