import { assert, describe, it } from '@effect/vitest'
import { ClaudeSessions } from '../src/claude-session.ts'

/**
 * How many idle warm Claude Code sessions a machine keeps by default (`maxWarmIdleSessions` unset): one per 2 GB of
 * memory, at least 1 and at most 16. A warm claude holds about 250 MB, and a 24 GB Mac kept 16 of them and swapped.
 */
const gb = 1024 ** 3

describe('the default warm-idle cap', () => {
  it('is one session per 2 GB, at least one and at most sixteen', () => {
    assert.strictEqual(ClaudeSessions.idleCapFor(24 * gb), 12, 'a 24 GB Mac keeps 12, not 16')
    assert.strictEqual(ClaudeSessions.idleCapFor(16 * gb), 8)
    assert.strictEqual(ClaudeSessions.idleCapFor(64 * gb), 16)
    assert.strictEqual(ClaudeSessions.idleCapFor(1 * gb), 1)
  })
})
