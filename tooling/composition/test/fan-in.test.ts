import { describe, it } from '@effect/vitest'
import { expectFrozen } from './frozen-guard.ts'

describe('no module becomes a hub most unit test files load (G15)', () => {
  // reason: parses every source of the eight source roots and walks each unit file's import closure
  it.effect('G15: no module grows its share of the unit files past its frozen one, and none crosses the threshold', () => expectFrozen('fan-in'), 60_000)
})
