import { assert, describe, it } from '@effect/vitest'
import usageScreen from '../src/tui/usage.ts'
import { lastDays, uncountedLine } from '../src/usage-coverage.ts'

const now = Date.UTC(2026, 11, 25, 6)
const before = Date.UTC(2026, 10, 25)

describe('a report that misses its oldest calls', () => {
  it('names the day it counts from, and by run the days it covers', () => {
    assert.strictEqual(uncountedLine({ groupBy: 'thread', before, now }), 'calls before 2026-11-25 are not counted in this view yet')
    assert.strictEqual(uncountedLine({ groupBy: 'run', before, now }), 'calls by run cover the last 30 days')
    assert.isUndefined(uncountedLine({ groupBy: 'thread', before: undefined, now }))
    assert.strictEqual(lastDays(now - 3_600_000, now), 'last day')
  })

  it('says so in the terminal screen too, instead of calling the history empty', () => {
    const format = usageScreen.actions?.find(action => action.key === 't')?.format
    assert.isDefined(format)
    const group = { key: 'th-1', calls: 2, inputTokens: 10, outputTokens: 5, cachedTokens: 0, costMicros: 1_000, estimatedCalls: 0 }
    const line = 'calls before 2026-11-25 are not counted in this view yet'
    assert.strictEqual(format?.({ groups: [], uncountedBefore: before }), line)
    assert.strictEqual(
      format?.({ groups: [group], uncountedBefore: before })
        ?.split('\n')
        .at(-1),
      line,
    )
    assert.notInclude(format?.({ groups: [group] }) ?? '', 'not counted')
  })
})
