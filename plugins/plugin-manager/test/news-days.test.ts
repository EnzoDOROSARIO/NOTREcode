import { assert, describe, it } from '@effect/vitest'
import { TextKit } from '@notrecode/runtime-contracts/text'
import { NewsDays } from '../src/ui/news-days.ts'

const now = new Date(2026, 11, 27, 15).getTime()
const at = (month: number, day: number, area = 'Threads') => ({
  id: `${month}-${day}-${area}`,
  text: 'A change.',
  area,
  at: new Date(2026, month - 1, day, 9).getTime(),
  unread: false,
})

describe('NewsDays', () => {
  it('cuts by day and by week from Monday, newest first', () => {
    const changes = [at(12, 8), at(12, 27), at(12, 26), at(12, 21), at(12, 20)]
    assert.deepStrictEqual(
      NewsDays.sections({ changes, by: 'day', now }).map(section => section.key),
      ['2026-12-27', '2026-12-26', '2026-12-21', '2026-12-20', '2026-12-08'],
    )
    assert.deepStrictEqual(
      NewsDays.sections({ changes, by: 'week', now }).map(section => [section.key, section.title, section.changes.length]),
      [
        ['2026-12-21', 'This week', 3],
        ['2026-12-14', 'Last week', 1],
        ['2026-12-07', `Week of ${TextKit.day({ at: new Date(2026, 11, 7).getTime(), now })}`, 1],
      ],
    )
  })

  it('names the busiest areas and counts the rest', () => {
    const changes = ['Runs', 'Threads', 'Threads', 'Memory', 'Web', 'Usage'].map((area, index) => at(12, index + 1, area))
    assert.strictEqual(NewsDays.summary(changes, 3), 'Threads\u00a02 · Runs\u00a01 · Memory\u00a01 · 2\u00a0other\u00a0areas')
    // One area left over is named instead.
    assert.strictEqual(NewsDays.summary(changes.slice(0, 5), 3), 'Threads\u00a02 · Runs\u00a01 · Memory\u00a01 · Web\u00a01')
  })
})
