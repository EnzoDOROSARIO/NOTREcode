import { describe } from '@effect/vitest'

import { stubParts } from './stub-parts.ts'

/**
 * Two lines green alone and red together, through the real `land-git.sh`: its unit step selects and asks the signed cache
 * again on the main the other line moved. A system test because each part starts real Vitest runs over a scratch
 * repository.
 */
describe.concurrent('land-git on a moved main', () => {
  stubParts('./moved-main-stub.sh', {
    "runs a line's own test again when main moved a module it loads": { part: 'own', checks: 6 },
    "runs a test main gained since the line's last gate": { part: 'peer', checks: 5 },
    'would land the first line if the key left the moved module out': { part: 'key', checks: 1 },
    'would land the second line if the gate kept its old selection': { part: 'selection', checks: 1 },
  })
})
