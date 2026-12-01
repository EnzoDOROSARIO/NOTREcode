import { assert, describe, it } from '@effect/vitest'
import { healthScreen } from '../src/app/screens/health.ts'

/**
 * A background failure a person can fix is only as useful as the step that fixes it. The row printed the problem first
 * and the hint after it, so on an 80-column terminal a long problem filled the row and the recovery step — the whole
 * reason the hint exists — was clipped to `…`. A hint that leads the row survives any problem length, and an entry whose
 * hint is empty (a failure the harness has no advice for) prints its problem alone instead of a divider with nothing
 * after it.
 */

/** The row the screen draws for one `health.list` entry, its detail the cell that carries the problem and the hint. */
const detail = (entry: { problem: string; hint: string }): string => {
  const [row] = healthScreen.rows({
    entries: [{ key: 'usage.record', source: 'usage.record', state: 'failing', count: 1, ...entry }],
  })
  assert.isDefined(row, 'the screen draws a row for the entry it read')
  return row.detail
}

describe('a health row with a long problem', () => {
  it('the hint leads the row', () => {
    const problem = 'the usage write failed: ' + 'x'.repeat(156)
    const text = detail({ problem, hint: 'Run `mao doctor`' })
    assert.isTrue(text.startsWith('Run `mao doctor` — the usage write failed'), `the recovery step comes first: ${text}`)
  })

  it('an empty hint shows only the problem', () => {
    assert.strictEqual(detail({ problem: 'short problem', hint: '' }), 'short problem')
  })
})
