import { describe } from '@effect/vitest'

import { stubParts } from './stub-parts.ts'

/**
 * The time limit a lander without GNU timeout (macOS) writes for itself (`land-git.sh` `own_timeout`): exit codes kept,
 * 124 on the limit, and nothing of the command left, a nested timeout's group and a detached child included. Most parts
 * wait for a limit to pass, so they wait side by side.
 */
describe.concurrent('land-git own_timeout', () => {
  stubParts('./own-timeout-stub.sh', {
    'keeps the exit code, the arguments and the streams of a command that ends by itself': { part: 'exits', checks: 5 },
    'ends a stuck step with everything under it': { part: 'stuck', checks: 2 },
    'ends a nested timeout and its group at the outer limit': { part: 'nested', checks: 1 },
    'ends only the inner command at the inner limit': { part: 'inner', checks: 1 },
    'ends a child in a session of its own': { part: 'detached', checks: 1 },
    'ends its command when it is stopped itself': { part: 'stopped', checks: 1 },
    'is one file every child finds, kept while its text and mode are right': { part: 'file', checks: 4 },
  })
})
