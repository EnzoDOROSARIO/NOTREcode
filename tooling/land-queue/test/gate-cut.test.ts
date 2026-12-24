import { describe } from '@effect/vitest'

import { stubParts } from './stub-parts.ts'

/** What a gate reads of the tests its deadline cut: `gates()` on a fake checkout, cache, shard run and vitest. */
describe.concurrent('a gate cut by its deadline', () => {
  stubParts('./gate-floor-stub.sh', {
    'refuses a red one file had finished with, and names the file that did not finish': { part: 'late', checks: 3 },
    'refuses a red in the shard round still running, and lands a cut round without one': { part: 'round', checks: 3 },
    'refuses a red in the cache run still running': { part: 'cache', checks: 2 },
  })
})
