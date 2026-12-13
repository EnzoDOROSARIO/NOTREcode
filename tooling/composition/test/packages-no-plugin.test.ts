import { describe, it } from '@effect/vitest'
import { expectFrozen } from './frozen-guard.ts'

describe('packages and plugins depend in one direction (G3, G6)', () => {
  // reason: reads the tree, which a loaded landing host slows further
  it.effect('G3: no packages/* manifest depends on a plugin beyond the frozen list', () => expectFrozen('packages-no-plugin'), 60_000)
  // reason: reads the tree, which a loaded landing host slows further
  it.effect('G6: no plugin manifest depends on docklayout or a shell app beyond the frozen list', () => expectFrozen('plugin-shell-deps'), 60_000)
})
