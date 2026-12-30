import { assert, describe, it } from '@effect/vitest'
import { parseWorkersFile, withoutHeld } from '../worker.ts'

const now = 1_800_000_000_000

describe('a host the fleet holds back takes no test run', () => {
  it('leaves out the workers the live roster holds paused, by fleet host or by name, and says why', () => {
    // What `HostRoster.heldIn` reads from the live roster (plugins/fleet/test/host-roster.test.ts proves the decode).
    const held = [
      { id: 'eve-fixe', name: 'eve-fixe', why: { _tag: 'paused', until: null } },
      { id: 'cascade', name: 'cascade', why: { _tag: 'paused', until: now + 30 * 60_000 } },
      { id: 'spare-mac', name: '', why: { _tag: 'hours', words: 'Allowed 00:00–08:00' } },
    ] as const
    const parsed = parseWorkersFile(
      JSON.stringify({
        workers: [
          { name: 'eve', ssh: 'eve-wsl', host: 'eve-fixe' },
          { name: 'cascade', ssh: 'cascade-lan' },
          { name: 'spare-mac', ssh: 'spare-mac' },
          { name: 'm1', ssh: 'm1-prime', host: 'm1-prime' },
        ],
      }),
    )
    assert.equal(parsed._tag, 'Workers')
    const workers = parsed._tag === 'Workers' ? parsed.workers : []
    const result = withoutHeld({ workers, held, now })

    assert.deepEqual(
      result.kept.map(worker => worker.workerId),
      ['m1'],
      'an unpaused host keeps its runs',
    )
    assert.deepEqual(result.skipped, [
      { workerId: 'eve', message: 'fleet host eve-fixe is paused (until resumed); `notre fleet resume eve-fixe` lets runs in' },
      { workerId: 'cascade', message: 'fleet host cascade is paused (30 min left); `notre fleet resume cascade` lets runs in' },
      {
        workerId: 'spare-mac',
        message:
          'fleet host spare-mac has limited hours (Allowed 00:00–08:00), and a test run has no fixed end; `notre fleet hours spare-mac --always` lets runs in',
      },
    ])
  })

  it('keeps every worker when the roster holds nothing back', () => {
    const workers = [{ workerId: 'eve', sshTarget: 'eve-wsl' }]
    assert.deepEqual(withoutHeld({ workers, held: [], now }).kept, workers)
  })
})
