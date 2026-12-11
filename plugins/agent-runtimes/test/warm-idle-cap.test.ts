import { assert, describe, it } from '@effect/vitest'
import { ClaudeSessions } from '../src/claude-session.ts'

/**
 * How many idle warm Claude Code sessions a machine keeps by default (`maxWarmIdleSessions` unset): one per 4 GB of
 * memory, at least 1 and at most 6. A warm claude holds about 250 MB, and a 24 GB Mac kept 16 of them and swapped.
 */
const gb = 1024 ** 3

describe('the default warm-idle cap', () => {
  it('is one session per 4 GB, at least one and at most six', () => {
    assert.strictEqual(ClaudeSessions.idleCapFor(24 * gb), 6, 'a 24 GB Mac keeps 6, not 16')
    assert.strictEqual(ClaudeSessions.idleCapFor(16 * gb), 4)
    assert.strictEqual(ClaudeSessions.idleCapFor(64 * gb), 6)
    assert.strictEqual(ClaudeSessions.idleCapFor(2 * gb), 1)
  })
})
