import { assert, describe, it } from '@effect/vitest'
import { SystemPlan } from '../system-plan.ts'

/**
 * The gate's system step (system-plan.ts) on the selection that ran l-hot-default past its budget twice on 2026-12-17:
 * 31 reached system files, 1621 s of file time as main-system recorded it, run on two workers with no timings (816 s
 * of wall).
 */
const recorded = new Map<string, number>([
  ['apps/cli/test/agent-mail-peer.system.test.ts', 26107],
  ['apps/cli/test/attach.system.test.ts', 18735],
  ['apps/cli/test/build-targets.system.test.ts', 98415],
  ['apps/cli/test/bundle-pty.system.test.ts', 8621],
  ['apps/cli/test/bundle-smoke.system.test.ts', 53157],
  ['apps/cli/test/config-live.system.test.ts', 19309],
  ['apps/cli/test/confirm-pty.system.test.ts', 14533],
  ['apps/cli/test/events-cross-process.system.test.ts', 9835],
  ['apps/cli/test/fleet-coordinator-restart.system.test.ts', 51795],
  ['apps/cli/test/manifest-refresh.system.test.ts', 7459],
  ['apps/cli/test/relay-serve-peer.system.test.ts', 98643],
  ['apps/cli/test/serve-hot-default.system.test.ts', 11096],
  ['apps/cli/test/serve-hot-manifest.system.test.ts', 7907],
  ['apps/cli/test/serve-manifest-reload.system.test.ts', 7660],
  ['apps/cli/test/serve-once.system.test.ts', 26738],
  ['apps/cli/test/serve.system.test.ts', 5024],
  ['apps/cli/test/test-owner-loss.system.test.ts', 35364],
  ['apps/cli/test/watch-cross-process.system.test.ts', 10717],
  ['apps/cli/test/web-requests.system.test.ts', 33882],
  ['apps/web/test/fleet-hosts-manage.system.test.ts', 61025],
  ['apps/web/test/secret-share-picker.system.test.ts', 55886],
  ['apps/web/test/served-contract-drift.system.test.ts', 98870],
  ['apps/web/test/served-hot-reload-plugins.system.test.ts', 159114],
  ['apps/web/test/served-view-swap.system.test.ts', 255227],
  ['packages/transport/test/foreign-http-caller.system.test.ts', 4606],
  ['plugins/agent-browser/test/channels.system.test.ts', 20082],
  ['plugins/agent-mail/test/send-via-peer.system.test.ts', 26529],
  ['plugins/compute/test/compute-serve.system.test.ts', 23112],
  ['plugins/server-clients/test/server-clients.system.test.ts', 164175],
  ['tooling/fleet-lead/test/order-handoff.system.test.ts', 67468],
  ['verification/test/scratch-remote.system.test.ts', 139806],
])
const always = ['apps/cli/test/bundle-pty.system.test.ts', 'apps/cli/test/bundle-smoke.system.test.ts']
const settings = { always, durations: recorded, wallSeconds: 300, lanes: 4, maxFileSeconds: 120, unknownSeconds: 60 }

describe('system plan', () => {
  it('fits the l-hot-default selection inside the wall on four lanes and leaves the slow files to main-system', () => {
    const files = [...recorded.keys()]
    const total = files.reduce((sum, file) => sum + (recorded.get(file) ?? 0), 0) / 1000
    assert.isAbove(total, 1600, 'the selection that timed out: over 1600 s of file time')
    const result = SystemPlan.plan({ ...settings, files })
    assert.isAtMost(result.wallSeconds, 300)
    for (const file of always) assert.include(result.run, file)
    const slow = result.deferred.filter(file => file.why === 'slow').map(file => file.file)
    assert.sameMembers(slow, [
      'apps/web/test/served-view-swap.system.test.ts',
      'plugins/server-clients/test/server-clients.system.test.ts',
      'apps/web/test/served-hot-reload-plugins.system.test.ts',
      'verification/test/scratch-remote.system.test.ts',
    ])
    assert.sameMembers([...result.run, ...result.deferred.map(file => file.file)], files, 'every file runs here or on main-system')
    assert.include(SystemPlan.note(result), 'to main-system, slow: ')
  })

  it('runs a file with no record (a new test never proven anywhere) and the always files, whatever the wall', () => {
    const result = SystemPlan.plan({ ...settings, files: ['new.system.test.ts', 'apps/web/test/served-contract-drift.system.test.ts'], wallSeconds: 10 })
    assert.deepStrictEqual(result.run, [...always, 'new.system.test.ts'])
    assert.deepStrictEqual(result.deferred, [{ file: 'apps/web/test/served-contract-drift.system.test.ts', seconds: 99, why: 'over-wall' }])
    assert.strictEqual(SystemPlan.note({ run: [], deferred: [], wallSeconds: 0 }), '')
  })

  it('folds a gate report into the book, relative to the checkout, keeping the files it did not run', () => {
    const results = JSON.stringify({
      testResults: [{ name: '/w/apps/cli/test/serve.system.test.ts', startTime: 1000, endTime: 4500 }],
    })
    const next = SystemPlan.record({ durations: SystemPlan.readDurations('a.system.test.ts\t2000\nbroken\n'), results, root: '/w' })
    assert.strictEqual(SystemPlan.writeDurations(next), 'a.system.test.ts\t2000\napps/cli/test/serve.system.test.ts\t3500\n')
    assert.strictEqual(SystemPlan.record({ durations: next, results: 'not json', root: '/w' }).size, 2)
  })
})
