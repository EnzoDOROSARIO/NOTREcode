import { assert, describe, it } from '@effect/vitest'
import { Cadence, defaultSchedule, type PlaceState, type PolledMessage } from '../src/schedule.ts'

const { applyPage, duePlaces, nextAlarm, nextDelay, touch } = Cadence

/** On the one-minute grid idle places share. */
const now = 1_000_020_000
const unlimited = { remaining: 5, resetAfterMs: 5_000 }

const place = (overrides: Partial<PlaceState> = {}): PlaceState => ({
  place: 'thread-1',
  guild: 'guild-1',
  cursor: '100',
  lastActivityAt: null,
  emptyPolls: 0,
  dueAt: now,
  blockedUntil: 0,
  ...overrides,
})

const person = (id: string, text = `message ${id}`): PolledMessage => ({ id, human: true, authorId: 'person-1', authorName: 'Ada', text })

describe('applyPage', () => {
  it('pins the cursor on the first read and hands nothing from before the bridge watched', () => {
    const applied = applyPage({
      state: place({ cursor: null }),
      messages: [person('90')],
      bot: 'bot-1',
      bucket: unlimited,
      pageSize: 100,
      schedule: defaultSchedule,
      now,
    })
    assert.deepStrictEqual(applied.messages, [])
    assert.strictEqual(applied.state.cursor, '90')
  })

  it('pins an empty place on its first read, so the first message in a new thread is handed over', () => {
    const read = (state: PlaceState, messages: ReadonlyArray<PolledMessage>) =>
      applyPage({ state, messages, bot: 'bot-1', bucket: unlimited, pageSize: 100, schedule: defaultSchedule, now })
    const empty = read(place({ cursor: null }), [])
    assert.deepStrictEqual(empty.messages, [])
    const next = read(empty.state, [person('101', 'first reply')])
    assert.deepStrictEqual(
      next.messages.map(message => message.text),
      ['first reply'],
    )
  })

  it('hands people messages after the cursor oldest first, skipping the bot, system messages and anything already handed', () => {
    const messages = [person('103'), { ...person('104'), authorId: 'bot-1' }, person('99'), person('100'), { ...person('102'), human: false }, person('101')]
    const applied = applyPage({ state: place(), messages, bot: 'bot-1', bucket: unlimited, pageSize: 100, schedule: defaultSchedule, now })
    assert.deepStrictEqual(
      applied.messages.map(message => message.id),
      ['101', '103'],
    )
    // The bot's own post still moves the cursor, so it is never read again.
    assert.strictEqual(applied.state.cursor, '104')
    assert.strictEqual(applied.state.lastActivityAt, now)
  })

  it('orders snowflakes numerically, not as text', () => {
    const applied = applyPage({
      state: place({ cursor: '9' }),
      messages: [person('11'), person('10')],
      bot: null,
      bucket: unlimited,
      pageSize: 100,
      schedule: defaultSchedule,
      now,
    })
    assert.deepStrictEqual(
      applied.messages.map(message => message.id),
      ['10', '11'],
    )
  })

  it('hands nothing twice when an alarm is delivered again with the same page', () => {
    const first = applyPage({ state: place(), messages: [person('101')], bot: null, bucket: unlimited, pageSize: 100, schedule: defaultSchedule, now })
    const again = applyPage({
      state: first.state,
      messages: [person('101')],
      bot: null,
      bucket: unlimited,
      pageSize: 100,
      schedule: defaultSchedule,
      now: now + 2_000,
    })
    assert.strictEqual(first.messages.length, 1)
    assert.strictEqual(again.messages.length, 0)
  })

  it('reads a full page again at once: more messages are waiting', () => {
    const applied = applyPage({
      state: place(),
      messages: [person('101'), person('102')],
      bot: null,
      bucket: unlimited,
      pageSize: 2,
      schedule: defaultSchedule,
      now,
    })
    assert.strictEqual(applied.state.dueAt, now)
  })

  it('waits out an empty bucket before reading the place again', () => {
    const applied = applyPage({
      state: place(),
      messages: [],
      bot: null,
      bucket: { remaining: 0, resetAfterMs: 4_500 },
      pageSize: 100,
      schedule: defaultSchedule,
      now,
    })
    assert.strictEqual(applied.state.blockedUntil, now + 4_500)
    assert.strictEqual(nextAlarm({ places: [applied.state], now, globalBlockedUntil: 0 }), now + 4_500)
  })
})

describe('adaptive schedule', () => {
  it('reads an active place every two seconds for five minutes after its last message', () => {
    const active = place({ lastActivityAt: now - 4 * 60_000 })
    assert.strictEqual(nextDelay(active, defaultSchedule, now), 2_000)
    const applied = applyPage({ state: active, messages: [], bot: null, bucket: unlimited, pageSize: 100, schedule: defaultSchedule, now })
    assert.strictEqual(applied.state.dueAt, now + 2_000)
    assert.strictEqual(applied.state.emptyPolls, 0)
  })

  it('doubles the delay on each empty read once idle, up to a minute', () => {
    const delays: Array<number> = []
    let state = place({ lastActivityAt: now - 6 * 60_000 })
    let at = now
    for (let read = 0; read < 8; read++) {
      const applied = applyPage({ state, messages: [], bot: null, bucket: unlimited, pageSize: 100, schedule: defaultSchedule, now: at })
      delays.push(applied.state.dueAt - at)
      at = applied.state.dueAt
      state = applied.state
    }
    assert.deepStrictEqual(delays, [4_000, 8_000, 16_000, 32_000, 60_000, 60_000, 60_000, 60_000])
  })

  it('stops changing an idle place once its delay is at the ceiling, so an idle read writes no row', () => {
    let state = place({ lastActivityAt: now - 60 * 60_000 })
    const counts: Array<number> = []
    for (let read = 0; read < 20; read++) {
      state = applyPage({ state, messages: [], bot: null, bucket: unlimited, pageSize: 100, schedule: defaultSchedule, now: state.dueAt }).state
      counts.push(state.emptyPolls)
    }
    assert.deepStrictEqual(counts.slice(-3), [16, 16, 16])
  })

  it('goes back to two seconds on a new message or a touch', () => {
    const idle = place({ lastActivityAt: now - 60 * 60_000, emptyPolls: 9, dueAt: now + 60_000 })
    const messaged = applyPage({ state: idle, messages: [person('101')], bot: null, bucket: unlimited, pageSize: 100, schedule: defaultSchedule, now })
    assert.strictEqual(messaged.state.dueAt, now + 2_000)
    const touched = touch(idle, defaultSchedule, now)
    assert.strictEqual(touched.dueAt, now + 2_000)
    assert.strictEqual(nextDelay(touched, defaultSchedule, now), 2_000)
  })
})

describe('duePlaces and nextAlarm', () => {
  it('reads due places oldest first, skips blocked ones, and caps reads per alarm', () => {
    const places = [
      place({ place: 'late', dueAt: now - 10 }),
      place({ place: 'early', dueAt: now - 1_000 }),
      place({ place: 'blocked', dueAt: now - 5_000, blockedUntil: now + 1 }),
      place({ place: 'future', dueAt: now + 1_000 }),
    ]
    assert.deepStrictEqual(
      duePlaces({ places, schedule: defaultSchedule, now, globalBlockedUntil: 0 }).map(state => state.place),
      ['early', 'late'],
    )
    assert.deepStrictEqual(
      duePlaces({ places, schedule: { ...defaultSchedule, maxPollsPerTick: 1 }, now, globalBlockedUntil: 0 }).map(state => state.place),
      ['early'],
    )
    assert.deepStrictEqual(duePlaces({ places, schedule: defaultSchedule, now, globalBlockedUntil: now + 1 }), [])
  })

  it('reads an idle place early when its due time is within a quarter of its delay, so idle places share one alarm', () => {
    const idle = { lastActivityAt: now - 60 * 60_000, emptyPolls: 16 }
    const places = [
      place({ place: 'due', ...idle, dueAt: now }),
      place({ place: 'soon', ...idle, dueAt: now + 14_000 }),
      place({ place: 'later', ...idle, dueAt: now + 16_000 }),
      place({ place: 'active-soon', lastActivityAt: now, dueAt: now + 1_000 }),
    ]
    assert.deepStrictEqual(
      duePlaces({ places, schedule: defaultSchedule, now, globalBlockedUntil: 0 }).map(state => state.place),
      ['due', 'soon'],
    )
    // Read together once, they stay on the same minute from then on: N idle channels cost one bot's idle alarms.
    const after = ['due', 'soon'].map(
      name =>
        applyPage({ state: place({ place: name, ...idle }), messages: [], bot: null, bucket: unlimited, pageSize: 100, schedule: defaultSchedule, now }).state
          .dueAt,
    )
    assert.deepStrictEqual(after, [now + 60_000, now + 60_000])
  })

  it('spends one alarm a minute on a day of ten idle channels (the cost table idle row)', () => {
    let places = Array.from({ length: 10 }, (_, index) => place({ place: String(index), lastActivityAt: null, emptyPolls: 16, dueAt: index * 7_000 }))
    let at = 0
    let alarms = 0
    while (at < 86_400_000) {
      alarms++
      const due = new Set(duePlaces({ places, schedule: defaultSchedule, now: at, globalBlockedUntil: 0 }).map(state => state.place))
      places = places.map(state =>
        due.has(state.place)
          ? applyPage({ state, messages: [], bot: null, bucket: unlimited, pageSize: 100, schedule: defaultSchedule, now: at }).state
          : state,
      )
      at = nextAlarm({ places, now: at + 1, globalBlockedUntil: 0 }) ?? 86_400_000
    }
    // Staggered due times converge on the first alarms, then every channel shares the minute: 1,440 plus that start-up.
    assert.isAtMost(alarms, 1_445)
  })

  it('arms nothing when no place is watched, and never before a global rate limit', () => {
    assert.strictEqual(nextAlarm({ places: [], now, globalBlockedUntil: 0 }), null)
    assert.strictEqual(nextAlarm({ places: [place({ dueAt: now + 2_000 })], now, globalBlockedUntil: now + 9_000 }), now + 9_000)
    assert.strictEqual(nextAlarm({ places: [place({ dueAt: now - 50 })], now, globalBlockedUntil: 0 }), now)
  })
})
