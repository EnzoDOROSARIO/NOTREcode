import { describe, it } from '@effect/vitest'
import { expectFrozen } from './frozen-guard.ts'

describe('web tests boot fewer real systems (G14)', () => {
  // reason: reads the tree, which a loaded landing host slows further
  it.effect('G14: apps/web/test boots no more sessions, servers or browsers than frozen', () => expectFrozen('system-boots'), 60_000)
})
