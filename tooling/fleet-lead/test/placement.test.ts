import { assert, describe, it } from '@effect/vitest'
import type { Host } from '../config.ts'
import { place } from '../placement.ts'

const host = (name: string, sessions: number, roles?: ReadonlyArray<string>): Host => ({
  name,
  transport: 'local',
  repo: `/tmp/${name}`,
  worktrees: `/tmp/${name}-threads`,
  logs: `/tmp/${name}-logs`,
  sessions,
  ...(roles === undefined ? {} : { roles }),
})

describe('where the next agent session goes', () => {
  it('fills the host with the most free room first, and never past its cap', () => {
    const result = place({
      hosts: [host('small', 2), host('big', 6)],
      active: [
        { host: 'small', active: 1 },
        { host: 'big', active: 1 },
      ],
      need: 6,
    })
    assert.deepEqual(result.assignments, ['big', 'big', 'big', 'big', 'big', 'small'])
    assert.equal(result.unplaced, 0)
  })

  it('reports what does not fit instead of overfilling a host', () => {
    const result = place({
      hosts: [host('alpha', 2), host('beta', 1)],
      active: [{ host: 'alpha', active: 1 }],
      need: 4,
    })
    assert.deepEqual(result.assignments, ['alpha', 'beta'])
    assert.equal(result.unplaced, 2)
  })

  it('keeps a role filter, so work that needs a kind of machine never lands elsewhere', () => {
    const result = place({
      hosts: [host('mac', 4, ['mac-only']), host('linux', 4, ['linux'])],
      active: [],
      need: 2,
      role: 'linux',
    })
    assert.deepEqual(result.assignments, ['linux', 'linux'])
  })

  it('breaks a tie toward the host with the larger cap, then config order', () => {
    const result = place({ hosts: [host('first', 4), host('second', 4)], active: [], need: 3 })
    assert.deepEqual(result.assignments, ['first', 'second', 'first'])
  })

  it('names an active count for a host the config does not have', () => {
    const result = place({ hosts: [host('alpha', 1)], active: [{ host: 'ghost', active: 2 }], need: 1 })
    assert.deepEqual(result.unknown, ['ghost'])
    assert.deepEqual(result.assignments, ['alpha'])
  })

  it('treats hosts under 8 GiB free disk as full', () => {
    const result = place({
      hosts: [host('low', 4), host('boundary', 1), host('unknown', 1)],
      active: [],
      freeDisk: [
        { host: 'low', bytes: 8 * 1024 ** 3 - 1 },
        { host: 'boundary', bytes: 8 * 1024 ** 3 },
      ],
      need: 3,
    })
    assert.deepEqual(result.assignments, ['boundary'])
    assert.equal(result.unplaced, 2)
  })

  it('places nothing when every host is at its cap', () => {
    const result = place({ hosts: [host('alpha', 1)], active: [{ host: 'alpha', active: 1 }], need: 2 })
    assert.deepEqual(result.assignments, [])
    assert.equal(result.unplaced, 2)
  })
})
