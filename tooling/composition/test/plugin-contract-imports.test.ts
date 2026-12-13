import { describe, it } from '@effect/vitest'
import { expectFrozen } from './frozen-guard.ts'

describe('a plugin reaches another one through its contract (G4)', () => {
  // reason: parses every plugin source but its tests (about 900 files), which a loaded landing host slows further
  it.effect('G4: no plugin imports another one beyond its contract subpaths, outside the frozen list', () => expectFrozen('plugin-contract-imports'), 120_000)
})
