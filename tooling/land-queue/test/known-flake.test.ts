import { describe } from '@effect/vitest'

import { stubParts } from './stub-parts.ts'

/**
 * What a red that passed alone is, in `land-git.sh`'s `triage`: a flake with a row in `flakes.txt`, or a red of one host.
 * Each case of the stub runs the real `triage` against a fake checkout and rerun.
 */
describe.concurrent('known flakes and host reds', () => {
  stubParts('./known-flake-stub.sh', {
    'excuses a recorded flake without a rerun': { part: '1', checks: 6 },
    'reruns it for the line that edited its file': { part: '2', checks: 1 },
    'reruns it when its row is too old': { part: '3', checks: 1 },
    'refuses an unrecorded red that fails alone': { part: '4', checks: 2 },
    'reruns every flake when switched off': { part: '5', checks: 1 },
    'excuses a recorded system flake': { part: '6', checks: 1 },
    'reruns a recorded flake in a tree guard': { part: '7', checks: 2 },
    'takes no excuse for a proof': { part: '8', checks: 2 },
    "names a host's red and keeps it from flakes.txt": { part: '9', checks: 9 },
    'does not rerun what the floor named': { part: '10', checks: 1 },
    'does not renew an excuse nobody reran, as landing 3249 did': { part: '11', checks: 3 },
    'takes a host that skipped the case for no pass': { part: '12', checks: 1 },
  })
})
