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

const decide = (process: ObservedProcess, worktrees: ReadonlyArray<WorktreeIdentity>, at: number = now) =>
  classifySweep({ process, worktrees, now: at })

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
