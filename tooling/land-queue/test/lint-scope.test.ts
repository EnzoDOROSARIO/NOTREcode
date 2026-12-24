import { describe } from '@effect/vitest'

import { stubParts } from './stub-parts.ts'

/** What the gate's lint runs, in `land-git.sh`: the line's changed files, and each rule test once per gate. */
describe.concurrent('the lint of a gate', () => {
  stubParts('./lint-scope-stub.sh', {
    'keeps to the changed files when the planner fails': { part: 'failed', checks: 6 },
    'reads whether a manifest line is about oxlint': { part: 'manifest', checks: 3 },
    'keeps the scope of a re-gate': { part: 'regate', checks: 6 },
    'leaves the rule tests to the floor, and runs them when no green floor holds them': { part: 'floor', checks: 6 },
  })
})
