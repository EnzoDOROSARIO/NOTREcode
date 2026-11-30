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

/**
 * The counts are handed in by a scheduler, so they are external data: a negative, fractional or contradictory reading is a
 * reading the tool cannot trust. Trusting one costs a host its room and can overfill it, so the affected host alone is
 * dropped and named — separately from `unknown`, which is a config typo rather than a bad reading.
 */
describe('a count the scheduler got wrong', () => {
  it('drops only the host whose count is negative, and reports it apart from unknown', () => {
    const result = place({
      hosts: [host('a', 2), host('b', 2)],
      active: [
        { host: 'a', active: -1 },
        { host: 'b', active: 1 },
      ],
      need: 3,
    })
    assert.deepEqual(result.assignments, ['b'])
    assert.equal(result.unplaced, 2)
    assert.deepEqual(result.invalidCounts, ['a'])
    assert.deepEqual(result.unknown, [])
  })

  it('drops a host whose reading is fractional', () => {
    const result = place({
      hosts: [host('a', 2), host('b', 2)],
      active: [
        { host: 'a', active: 1.5 },
        { host: 'b', active: 1 },
      ],
      need: 2,
    })
    assert.deepEqual(result.assignments, ['b'])
    assert.equal(result.unplaced, 1)
    assert.deepEqual(result.invalidCounts, ['a'])
  })

  it('drops a host whose two readings contradict each other', () => {
    const result = place({
      hosts: [host('a', 2), host('b', 2)],
      active: [
        { host: 'a', active: 0 },
        { host: 'a', active: 1 },
        { host: 'b', active: 1 },
      ],
      need: 2,
    })
    assert.deepEqual(result.assignments, ['b'])
    assert.equal(result.unplaced, 1)
    assert.deepEqual(result.invalidCounts, ['a'])
  })

  it('accepts two identical readings as one, so a repeated probe does not cost the host its room', () => {
    const result = place({
      hosts: [host('a', 2)],
      active: [
        { host: 'a', active: 1 },
        { host: 'a', active: 1 },
      ],
      need: 2,
    })
    assert.deepEqual(result.assignments, ['a'])
    assert.equal(result.unplaced, 1)
    assert.deepEqual(result.invalidCounts, [])
  })

  it('treats a known host already at or past its cap as saturated, not invalid', () => {
    const result = place({
      hosts: [host('full', 2), host('over', 2), host('room', 2)],
      active: [
        { host: 'full', active: 2 },
        { host: 'over', active: 5 },
        { host: 'room', active: 0 },
      ],
      need: 3,
    })
    assert.deepEqual(result.assignments, ['room', 'room'])
    assert.equal(result.unplaced, 1)
    assert.deepEqual(result.invalidCounts, [])
  })

  it('keeps an omitted count at zero, so a host nobody measured still gets its whole cap', () => {
    const result = place({ hosts: [host('a', 2)], active: [], need: 3 })
    assert.deepEqual(result.assignments, ['a', 'a'])
    assert.equal(result.unplaced, 1)
    assert.deepEqual(result.invalidCounts, [])
  })

  it('names an unreadable count once even when the same bad host is reported twice', () => {
    const result = place({
      hosts: [host('a', 2), host('b', 2)],
      active: [
        { host: 'a', active: -1 },
        { host: 'a', active: -2 },
        { host: 'b', active: 0 },
      ],
      need: 2,
    })
    assert.deepEqual(result.assignments, ['b', 'b'])
    assert.deepEqual(result.invalidCounts, ['a'])
  })

  it('never places more than the need, even with every host wide open', () => {
    const result = place({ hosts: [host('a', 9), host('b', 9)], active: [], need: 2 })
    assert.equal(result.assignments.length, 2)
    assert.equal(result.unplaced, 0)
  })

  /** The caller serializes this object as its whole answer, so every field it gains is part of the published shape. */
  it('publishes the complete result shape to a JSON caller', () => {
    const result = place({
      hosts: [host('a', 2), host('b', 1)],
      active: [
        { host: 'a', active: -1 },
        { host: 'ghost', active: 3 },
      ],
      need: 2,
    })
    assert.equal(JSON.stringify(result), '{"assignments":["b"],"unplaced":1,"unknown":["ghost"],"invalidCounts":["a"]}')
  })
})
