import { describe } from '@effect/vitest'

import { stubParts } from './stub-parts.ts'

/** `land()` in `land-git.sh` leaves the verified commit to the queue host, and what a lander's own config changes. */
describe.concurrent('land-git-verify', () => {
  stubParts('./land-git-verify-stub.sh', {
    'names the token and the verified commit, one verdict per line, and pushes nothing': { part: 'land', checks: 6 },
    'refuses to land without a whole lander.conf': { part: 'config', checks: 4 },
    'says when its cache cannot hit': { part: 'signer', checks: 5 },
    "moves a local run's temp root onto the gate volume": { part: 'tmp', checks: 1 },
    'lands nothing on a precheck': { part: 'precheck', checks: 4 },
    'drops a known red that passed': { part: 'known', checks: 3 },
    'keeps the host load at both ends of a gate and caps its unit workers under load': { part: 'load', checks: 5 },
    'shards a selection by its own speed, and says so first': { part: 'shard', checks: 3 },
    'runs a bounded list without shards': { part: 'no-shard', checks: 2 },
    'retries a step the host killed once, then names the host and not the line': { part: 'host', checks: 6 },
  })
})
