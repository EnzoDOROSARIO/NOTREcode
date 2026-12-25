import { assert, describe, it } from '@effect/vitest'
import { ProcessStanding } from '../src/index.ts'

/** Shaped like a `/proc/<pid>/stat` line: `node` under a rule of `ananicy` is in the idle class (5, seen 2026-12-25), a daemon is not (0). */
const line = (name: string, policy: number) =>
  `1918623 (${name}) S 1 1 1 0 -1 4194304 100 0 0 0 1 1 0 0 36 16 7 0 500 1000 200 184467 1 1 0 0 0 0 0 0 0 0 0 0 17 3 0 ${String(policy)} 0 0 0`

describe('the scheduling class in a /proc stat line', () => {
  it('is idle only for policy 5, also when the program name holds spaces and brackets', () => {
    assert.isTrue(ProcessStanding.isIdleStat(line('node', 5)))
    assert.isTrue(ProcessStanding.isIdleStat(line('a (b) c', 5)))
    assert.isFalse(ProcessStanding.isIdleStat(line('node', 0)))
    assert.isFalse(ProcessStanding.isIdleStat(''))
  })
})
