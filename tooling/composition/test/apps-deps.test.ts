import { describe, it } from '@effect/vitest'
import { expectFrozen } from './frozen-guard.ts'

describe('apps compose plugins, they do not depend on them (G9)', () => {
  // reason: reads the tree, which a loaded landing host slows further
  it.effect('G9: no app declares more @notrecode dependencies than frozen', () => expectFrozen('apps-deps'), 60_000)
})
