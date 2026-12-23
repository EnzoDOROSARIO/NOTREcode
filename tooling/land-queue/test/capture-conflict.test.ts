import { describe } from '@effect/vitest'

import { stubParts } from './stub-parts.ts'

/** `stage()` in `land-git.sh` keeps main's pictures when a line retook the same ones, and refuses a conflict in source. */
describe.concurrent('capture-conflict', () => {
  stubParts('./capture-conflict-stub.sh', {
    'stages a line whose captures conflict, and names who a source conflict is with': { part: 'all', checks: 12 },
  })
})
