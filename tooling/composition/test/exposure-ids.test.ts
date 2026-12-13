import { describe, it } from '@effect/vitest'
import { expectFrozen } from './frozen-guard.ts'

describe('the core exposure tables shrink (G8)', () => {
  // reason: reads the tree, which a loaded landing host slows further
  it.effect('G8: the core exposure tables name no more plugin operation ids than frozen', () => expectFrozen('exposure-ids'), 60_000)
})
