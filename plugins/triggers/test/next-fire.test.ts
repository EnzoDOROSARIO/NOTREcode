import { assert, describe, it } from '@effect/vitest'
import { TimeSchedule } from '../src/time-schedule.ts'

const nextFireAt = TimeSchedule.nextFireAt

/**
 * A reminder's next fire time: the same arithmetic the timer and cron sources sleep on, read for the thread's
 * automations row and context card (never stored). null when nothing is coming.
 */

const base = {
  enabled: true,
  once: true,
  createdAt: 1_000_000,
  cursor: null,
  fires: 0,
  now: 1_000_000,
} as const

const timer = (config: Record<string, string | number>) => ({ source: { type: 'timer', config }, ...base })

describe('nextFireAt', () => {
  it('reads a one-shot timer at createdAt + after, and null once it fired or is disabled', () => {
    assert.strictEqual(nextFireAt(timer({ after: '1d' })), 1_000_000 + 86_400_000)
    assert.strictEqual(nextFireAt({ ...timer({ after: '1d' }), fires: 1 }), null)
    assert.strictEqual(nextFireAt({ ...timer({ after: '1d' }), cursor: { last: 1 } }), null)
    assert.strictEqual(nextFireAt({ ...timer({ after: '1d' }), enabled: false }), null)
    assert.strictEqual(nextFireAt(timer({ at: '2026-12-17T09:00:00Z' })), Date.UTC(2026, 11, 17, 9, 0))
  })

  it('steps a repeating timer past now and reads the next cron run from its cursor', () => {
    const every = timer({ every: '30m' })
    assert.strictEqual(nextFireAt(every), 1_000_000 + 1_800_000)
    assert.strictEqual(nextFireAt({ ...every, cursor: { last: 1_000_000 + 1_800_000 }, now: 1_000_000 + 2 * 1_800_000 + 5 }), 1_000_000 + 3 * 1_800_000)
    const createdAt = Date.UTC(2026, 0, 1, 10, 0)
    assert.strictEqual(
      nextFireAt({ ...base, createdAt, now: createdAt, once: false, source: { type: 'cron', config: { expression: '0 9 * * *', tz: 'UTC' } } }),
      Date.UTC(2026, 0, 2, 9, 0),
    )
  })

  it('answers null for a source that is not on a clock', () => {
    assert.strictEqual(nextFireAt({ ...base, source: { type: 'webhook', config: {} } }), null)
  })
})
