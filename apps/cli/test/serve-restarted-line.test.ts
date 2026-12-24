import { assert, describe, it } from '@effect/vitest'
import { restartRecord } from '../src/restart-record.ts'

/** Owner 2026-12-11: a restart left "handed … to pid …" and "stopped …" in the terminal, never when it came back nor on which build. */
describe('the line a restart leaves in the terminal', () => {
  const at = new Date(2026, 11, 11, 21, 52, 3).getTime()

  it('names the local time, the build it left and the one that serves now, and the new pid', () => {
    assert.strictEqual(
      restartRecord.restartedLine({ at, from: '0.0.3 (source a77b44a8fda1)', to: '0.0.3 (source a4f1b8f1fbec)', pid: 'pid 37147' }),
      'restarted 21:52:03 · a77b44a8 → a4f1b8f1 · pid 37147',
    )
  })

  it('keeps a released version as it is, and says when the successor recorded none', () => {
    assert.strictEqual(restartRecord.restartedLine({ at, from: '0.0.3', to: undefined, pid: 'pid 1' }), 'restarted 21:52:03 · 0.0.3 → unknown · pid 1')
  })
})
