import { describe, it } from '@effect/vitest'
import { expectFrozen } from './frozen-guard.ts'

describe('a plugin keeps its proof next to it (G11)', () => {
  // reason: reads every plugin's features.json
  it.effect('G11: no plugin proves a feature with more files outside it than frozen', () => expectFrozen('evidence-home'), 60_000)
})
