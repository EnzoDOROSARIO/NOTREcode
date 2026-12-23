import { describe } from '@effect/vitest'

import { stubParts } from './stub-parts.ts'

/** `stage()` in `land-git.sh` keeps the change id of every commit it rebases. */
describe.concurrent('change-id-carry', () => {
  stubParts('./change-id-carry-stub.sh', {
    'carries each change id to the commit that replays it': { part: 'all', checks: 6 },
  })
})
