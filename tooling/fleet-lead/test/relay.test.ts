import { assert, describe, it } from '@effect/vitest'
import type { Host } from '../config.ts'
import { relayPlan } from '../relay.ts'

const readOnlyHost: Host = {
  name: 'gamma',
  transport: 'ssh',
  target: 'user@gamma',
  repo: '~/dev/example',
  worktrees: '~/wt',
  logs: '~/logs',
  sessions: 2,
  roles: ['read-only-remote'],
}

describe('beaming a read-only host branch home', () => {
  it('fetches a worktree head into a staging ref, then pushes it as the branch', () => {
    const plan = relayPlan(readOnlyHost, ['flash-2'], ['feat/'])
    assert.deepEqual(plan.run, [
      ['git', 'fetch', 'user@gamma:~/wt/flash-2', '+HEAD:refs/heads/relay-flash-2'],
      ['git', 'push', '-f', 'origin', 'refs/heads/relay-flash-2:refs/heads/flash-2'],
    ])
    assert.deepEqual(plan.skipped, [])
  })

  it('skips a branch the host keeps local, with the prefix that makes it local', () => {
    const plan = relayPlan(readOnlyHost, ['feat/experiment', 'flash-2'], ['feat/', 'fix-'])
    assert.deepEqual(
      plan.skipped.map(entry => entry.branch),
      ['feat/experiment'],
    )
    assert.include(plan.skipped[0]?.reason ?? '', 'feat/')
    assert.equal(plan.run.length, 2)
  })

  it('skips a local host, which needs no relay at all', () => {
    const localHost: Host = {
      name: 'alpha',
      transport: 'local',
      repo: '/tmp/alpha',
      worktrees: '/tmp/alpha-threads',
      logs: '/tmp/alpha-logs',
      sessions: 4,
    }
    const plan = relayPlan(localHost, ['flash-2'], [])
    assert.deepEqual(plan.run, [])
    assert.include(plan.skipped[0]?.reason ?? '', 'needs no relay')
  })

  it('skips a branch named after the host, which is never an executor branch', () => {
    const plan = relayPlan(readOnlyHost, ['gamma'], [])
    assert.deepEqual(plan.run, [])
    assert.include(plan.skipped[0]?.reason ?? '', 'named after the host')
  })
})
