import { assert, describe, it } from '@effect/vitest'
import type { ObservedProcess, WorktreeIdentity } from '../sweep-observations.ts'
import { classifySweep } from '../sweep-observations.ts'

/**
 * Incidents from the live fleet, kept as the reason the classifier exists. The old sweep read a process's command line:
 * a tmux server whose transcript still named a worktree looked like that worktree's worker, a keeper had a name but no
 * log, and a `job-1` family matched everything spelled `job-1…`, `job-12` included.
 */
const now = 1_800_000_000_000
const graceMinutes = 10

const worktree = (path: string, workerSession: string, lastActivity: number | null = now - 60 * 60 * 1000): WorktreeIdentity => ({
  path,
  workerSession,
  lastActivity,
})

const observed = (overrides: Partial<ObservedProcess> = {}): ObservedProcess => ({
  kind: 'worker',
  cwd: '/srv/threads/job-1',
  session: 'dead',
  sessionName: 'job-1',
  ...overrides,
})

const decide = (process: ObservedProcess, worktrees: ReadonlyArray<WorktreeIdentity>, at: number = now) => classifySweep({ process, worktrees, now: at })

describe('sweep identity from what a host observed', () => {
  it('keeps an exact dead worker past grace, and only that one', () => {
    const worktrees = [worktree('/srv/threads/job-1', 'job-1')]
    const identity = decide(observed(), worktrees)
    assert.deepEqual(identity, {
      verdict: 'eligible',
      worktree: '/srv/threads/job-1',
      workerSession: 'job-1',
      lastActivity: now - 60 * 60 * 1000,
    })
  })

  it('keeps a tmux server whose transcript names an old worktree', () => {
    // The server's argv still carries the worktree it was started from, and its cwd sits in it; it is not that worker.
    const worktrees = [worktree('/srv/threads/job-1', 'job-1')]
    const identity = decide(observed({ kind: 'tmux-server' }), worktrees)
    assert.deepEqual(identity, { verdict: 'keep', reason: 'not-a-worker', worktree: null })
  })

  it('keeps a keeper that has a name but no log', () => {
    const worktrees = [worktree('/srv/threads/job-1', 'job-1', null)]
    const identity = decide(observed({ kind: 'keeper', sessionName: 'job-1' }), worktrees)
    assert.deepEqual(identity, { verdict: 'keep', reason: 'not-a-worker', worktree: null })
  })

  it('keeps a worker under job-12 when only job-1 is a configured worktree', () => {
    const worktrees = [worktree('/srv/threads/job-1', 'job-1')]
    const identity = decide(observed({ cwd: '/srv/threads/job-12', sessionName: 'job-12' }), worktrees)
    assert.deepEqual(identity, { verdict: 'keep', reason: 'outside-worktrees', worktree: null })
  })

  it('drops nothing inside the grace window', () => {
    const worktrees = [worktree('/srv/threads/job-1', 'job-1', now - graceMinutes * 60 * 1000 + 1)]
    const identity = decide(observed(), worktrees)
    assert.equal(identity.verdict, 'keep')
    assert.deepEqual(identity, { verdict: 'keep', reason: 'grace', worktree: '/srv/threads/job-1' })
  })
})

describe('the boundary between two similarly named worktrees', () => {
  it('tells job-1 and job-12 apart, and lets each answer for its own worker', () => {
    // A prefix boundary (`cwd.startsWith(path)`) makes this cwd match both rows, so the exact worker reads ambiguous and
    // then, once fed to the decision, keep. The answers below are the two that a prefix cannot produce.
    const worktrees = [worktree('/srv/threads/job-1', 'job-1'), worktree('/srv/threads/job-12', 'job-12')]
    assert.deepEqual(decide(observed({ cwd: '/srv/threads/job-12', sessionName: 'job-12' }), worktrees), {
      verdict: 'eligible',
      worktree: '/srv/threads/job-12',
      workerSession: 'job-12',
      lastActivity: now - 60 * 60 * 1000,
    })
    assert.deepEqual(decide(observed({ cwd: '/srv/threads/job-1' }), worktrees).verdict, 'eligible')
  })

  it('accepts a cwd below the configured worktree', () => {
    const identity = decide(observed({ cwd: '/srv/threads/job-1/apps/cli' }), [worktree('/srv/threads/job-1', 'job-1')])
    assert.equal(identity.verdict, 'eligible')
  })

  it('refuses a cwd the worktree only spells the beginning of', () => {
    const worktrees = [worktree('/srv/threads/job-1', 'job-1')]
    assert.deepEqual(decide(observed({ cwd: '/srv/threads/job-1-old', sessionName: 'job-1' }), worktrees), {
      verdict: 'keep',
      reason: 'outside-worktrees',
      worktree: null,
    })
  })

  it('keeps when two configured worktrees both claim the cwd', () => {
    const worktrees = [worktree('/srv/threads', 'keeper'), worktree('/srv/threads/job-1', 'job-1')]
    assert.deepEqual(decide(observed({ cwd: '/srv/threads/job-1' }), worktrees), {
      verdict: 'keep',
      reason: 'ambiguous-worktree',
      worktree: null,
    })
  })

  it('keeps when the same worktree is configured twice, trailing slash or not', () => {
    const worktrees = [worktree('/srv/threads/job-1', 'job-1'), worktree('/srv/threads/job-1/', 'job-1')]
    assert.deepEqual(decide(observed(), worktrees), { verdict: 'keep', reason: 'invalid-worktrees', worktree: null })
  })

  it('reads one configured trailing slash as the same worktree', () => {
    assert.equal(decide(observed(), [worktree('/srv/threads/job-1/', 'job-1')]).verdict, 'eligible')
  })
})

describe('evidence that is missing, contradictory or unreadable keeps', () => {
  const worktrees = [worktree('/srv/threads/job-1', 'job-1')]

  it('keeps a lander and an unclassified process', () => {
    assert.deepEqual(decide(observed({ kind: 'lander' }), worktrees), { verdict: 'keep', reason: 'not-a-worker', worktree: null })
    assert.deepEqual(decide(observed({ kind: 'unknown' }), worktrees), { verdict: 'keep', reason: 'not-a-worker', worktree: null })
  })

  it('keeps a cwd that is not an absolute path', () => {
    assert.deepEqual(decide(observed({ cwd: 'threads/job-1' }), worktrees), { verdict: 'keep', reason: 'invalid-cwd', worktree: null })
  })

  it('keeps a process whose ancestry names no worker session', () => {
    assert.deepEqual(decide(observed({ sessionName: null }), worktrees), {
      verdict: 'keep',
      reason: 'session-unobserved',
      worktree: '/srv/threads/job-1',
    })
  })

  it('keeps a process whose ancestry names a different worktree than its cwd', () => {
    assert.deepEqual(decide(observed({ sessionName: 'job-12' }), worktrees), {
      verdict: 'keep',
      reason: 'session-mismatch',
      worktree: '/srv/threads/job-1',
    })
  })

  it('keeps when liveness was never observed', () => {
    assert.deepEqual(decide(observed({ session: 'unknown' }), worktrees), {
      verdict: 'keep',
      reason: 'liveness-unknown',
      worktree: '/srv/threads/job-1',
    })
  })

  it('keeps a worker whose worktree has no activity row', () => {
    assert.deepEqual(decide(observed(), [worktree('/srv/threads/job-1', 'job-1', null)]), {
      verdict: 'keep',
      reason: 'no-activity',
      worktree: '/srv/threads/job-1',
    })
  })

  it('keeps timestamps it cannot read, and an alive session however old the log', () => {
    assert.equal(decide(observed(), [worktree('/srv/threads/job-1', 'job-1', Number.NaN)]).verdict, 'keep')
    assert.deepEqual(decide(observed(), [worktree('/srv/threads/job-1', 'job-1', Number.NaN)]), {
      verdict: 'keep',
      reason: 'invalid-observation',
      worktree: '/srv/threads/job-1',
    })
    assert.deepEqual(decide(observed({ session: 'alive' }), worktrees), {
      verdict: 'keep',
      reason: 'grace',
      worktree: '/srv/threads/job-1',
    })
  })

  it('keeps a configured worktree it cannot name an owner for', () => {
    assert.deepEqual(decide(observed(), [worktree('/srv/threads/job-1', ' job-1')]), {
      verdict: 'keep',
      reason: 'invalid-worktrees',
      worktree: null,
    })
    assert.deepEqual(decide(observed(), [worktree('srv/threads/job-1', 'job-1')]), {
      verdict: 'keep',
      reason: 'invalid-worktrees',
      worktree: null,
    })
  })

  it('opens the window exactly at ten minutes of silence', () => {
    const exactly = worktree('/srv/threads/job-1', 'job-1', now - graceMinutes * 60 * 1000)
    assert.equal(decide(observed(), [exactly]).verdict, 'eligible')
    const inside = worktree('/srv/threads/job-1', 'job-1', now - graceMinutes * 60 * 1000 + 1)
    assert.equal(decide(observed(), [inside]).verdict, 'keep')
  })
})
