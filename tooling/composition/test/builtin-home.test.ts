import { describe, it } from '@effect/vitest'
import { expectFrozen } from './frozen-guard.ts'

describe('a built-in entry lives in its plugin (G7)', () => {
  // reason: reads the tree, which a loaded landing host slows further
  it.effect('G7: no packages/runtime built-in file beyond the frozen list', () => expectFrozen('runtime-builtins'), 60_000)
  // reason: reads the tree, which a loaded landing host slows further
  it.effect('G7: every plugin outside the frozen list has src/builtin.ts exported as ./builtin', () => expectFrozen('plugins-without-builtin'), 60_000)
})
