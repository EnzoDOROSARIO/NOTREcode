import { assert, describe, it } from '@effect/vitest'
import { dayMarks } from '../src/days.ts'
import { type LayoutBranch, layoutBranches } from '../src/layout.ts'

/**
 * The branch map's day markers: local midnights read through the roots that leave main, today running to now, and the
 * midnight and noon ticks that mark them.
 */

const localAt = (day: number, hours: number, minutes = 0) => new Date(2026, 11, day, hours, minutes).getTime()
const now = localAt(16, 14, 30)

const branch = (id: string, parent: string | null, forkAt: number, live: boolean): LayoutBranch => ({
  id,
  parent,
  forkAt,
  tipAt: forkAt + 60_000,
  live,
})

const layout = layoutBranches([
  branch('older', null, localAt(14, 11), false),
  branch('yesterday', null, localAt(15, 10), false),
  branch('yesterday-side', 'yesterday', localAt(15, 12), false),
  branch('today', null, localAt(16, 9), true),
])

const rootsOf = () => layout.units.filter(unit => unit.parentUnit === null)

describe('dayMarks', () => {
  it('names today, yesterday and the weekday days back from now', () => {
    const marks = dayMarks({ layout, now, floor: layout.bounds.left - 400 })
    assert.deepStrictEqual(
      marks.days.slice(0, 4).map(day => day.label),
      ['Today · Dec 16', 'Yesterday · Dec 15', 'Mon, Dec 14', 'Sun, Dec 13'],
    )
    for (let index = 1; index < marks.days.length; index++) {
      assert.strictEqual(marks.days[index]?.endX, marks.days[index - 1]?.startX, 'each day ends where the newer one starts')
    }
  })

  it('reads a midnight between the roots that bracket it and stretches today to the end of main', () => {
    const roots = rootsOf()
    const [older, yesterday, today] = roots
    assert.isDefined(older)
    assert.isDefined(yesterday)
    assert.isDefined(today)
    assert.strictEqual(older?.forkAt, localAt(14, 11))
    assert.strictEqual(yesterday?.forkAt, localAt(15, 10))
    assert.strictEqual(today?.forkAt, localAt(16, 9))
    const marks = dayMarks({ layout, now, floor: layout.bounds.left - 400 })
    const todayMidnight = marks.days[0]?.startX ?? Number.NaN
    const span = (today?.forkAt ?? 0) - (yesterday?.forkAt ?? 0)
    const expected = (yesterday?.x ?? 0) + ((localAt(16, 0) - (yesterday?.forkAt ?? 0)) / span) * ((today?.x ?? 0) - (yesterday?.x ?? 0))
    assert.closeTo(todayMidnight, expected, 1e-6, 'today’s midnight interpolates between yesterday’s and today’s roots')
    assert.closeTo(marks.days[0]?.endX ?? Number.NaN, layout.now, 1e-6, 'today runs to the end of main at now')
    assert.closeTo(marks.days[2]?.startX ?? Number.NaN, (older?.x ?? 0) - 11 * 2, 1e-6, 'older than the oldest root keeps the mockup’s two units an hour')
  })

  it('ticks every local midnight with a noon tick between, none after now', () => {
    const afternoon = dayMarks({ layout, now, floor: layout.bounds.left - 400 })
    const xs = afternoon.ticks.map(tick => tick.x)
    assert.deepStrictEqual(
      xs,
      xs.toSorted((a, b) => a - b),
      'ticks run left to right',
    )
    for (const day of afternoon.days)
      assert.isTrue(
        afternoon.ticks.some(tick => tick.midnight && Math.abs(tick.x - day.startX) < 1e-9),
        `a midnight tick at ${day.label}`,
      )
    const todayStart = afternoon.days[0]?.startX ?? Number.NaN
    assert.isTrue(
      afternoon.ticks.some(tick => !tick.midnight && tick.x > todayStart),
      'today’s noon is ticked once it has passed',
    )
    const morning = dayMarks({ layout, now: localAt(16, 9), floor: layout.bounds.left - 400 })
    const morningStart = morning.days[0]?.startX ?? Number.NaN
    assert.isFalse(
      morning.ticks.some(tick => !tick.midnight && tick.x > morningStart),
      'a noon still ahead of now is not ticked',
    )
  })

  it('stops once a day starts left of the floor', () => {
    const all = dayMarks({ layout, now, floor: layout.bounds.left - 400 })
    const floor = (all.days[2]?.startX ?? 0) + 1
    const marks = dayMarks({ layout, now, floor })
    assert.strictEqual(marks.days.length, 3)
    assert.isTrue((marks.days[2]?.startX ?? 0) < floor)
  })
})
