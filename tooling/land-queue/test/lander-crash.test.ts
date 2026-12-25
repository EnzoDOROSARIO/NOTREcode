import { describe } from '@effect/vitest'

import { stubParts } from './stub-parts.ts'

/** `ask` in `land-git.sh`: a lander command that died is asked once more, and dead twice it ends the gate as the host's, never as an empty answer. */
describe.concurrent('lander crash', () => {
  stubParts('./lander-crash-stub.sh', {
    'retries the step the host killed, or names the host': { part: 'retry', checks: 3 },
    'excuses no red because the triage died': { part: 'triage', checks: 4 },
    'trusts no red of an earlier main unchecked': { part: 'known', checks: 3 },
    'keeps the reds that ended before a deadline': { part: 'deadline', checks: 2 },
    'pushes no tree without its repair': { part: 'repair', checks: 2 },
    'runs no whole project for a repair without a file': { part: 'rerun', checks: 3 },
    'refuses no line because nobody read its red': { part: 'ids', checks: 2 },
    'refuses no line for a question that died': { part: 'read', checks: 3 },
    'skips no file of the selection': { part: 'split', checks: 3 },
  })
})
