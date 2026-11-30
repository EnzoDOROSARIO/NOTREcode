import { assert, it } from '@effect/vitest'
import type { Host } from '../config.ts'
import { place } from '../placement.ts'

const host = (name: string, sessions: number): Host => ({
  name,
  transport: 'local',
  repo: `/tmp/${name}`,
  worktrees: `/tmp/${name}-threads`,
  logs: `/tmp/${name}-logs`,
  sessions,
})

const GiB = 1024 ** 3

it('contradicting disk readings leave the host out, whatever order they arrive in', () => {
  for (const bytes of [
    [2, 30],
    [30, 2],
  ]) {
    const result = place({
      hosts: [host('wide', 6), host('healthy', 2)],
      active: [],
      need: 3,
      freeDisk: [
        { host: 'wide', bytes: bytes[0]! * GiB },
        { host: 'wide', bytes: bytes[1]! * GiB },
        { host: 'healthy', bytes: 30 * GiB },
      ],
    })
    assert.deepStrictEqual(result.assignments, ['healthy', 'healthy'])
    assert.strictEqual(result.unplaced, 1)
  }
})

it('accepts equal and boundary readings and rejects invalid or missing readings', () => {
  const run = (freeDisk: ReadonlyArray<{ host: string; bytes: number }>) => place({ hosts: [host('wide', 1)], active: [], need: 1, freeDisk }).assignments
  assert.deepStrictEqual(
    run([
      { host: 'wide', bytes: 30 * GiB },
      { host: 'wide', bytes: 30 * GiB },
    ]),
    ['wide'],
  )
  assert.deepStrictEqual(run([{ host: 'wide', bytes: 8 * GiB }]), ['wide'])
  for (const bytes of [NaN, -1, Infinity]) {
    assert.deepStrictEqual(
      run([
        { host: 'wide', bytes: 30 * GiB },
        { host: 'wide', bytes },
      ]),
      [],
    )
    assert.deepStrictEqual(
      run([
        { host: 'wide', bytes },
        { host: 'wide', bytes: 30 * GiB },
      ]),
      [],
    )
  }
  assert.deepStrictEqual(run([]), [])
})

it('places both hosts when disk readings are omitted', () => {
  const result = place({ hosts: [host('wide', 1), host('healthy', 1)], active: [], need: 2 })
  assert.deepStrictEqual(result.assignments, ['wide', 'healthy'])
})
