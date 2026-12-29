import { assert, describe, it } from '@effect/vitest'
import { type KeptSession, SessionKept } from '../src/session-kept.ts'

/**
 * A wake or a replay runs with the first turn's input, which names no session. The thread's latest marker is then the only
 * record of which session it goes on: that session keeps the documents it was told and writes no second marker when
 * nothing changed. A session the marker does not name keeps nothing.
 */
const instructions = { system: 'Instructions from notrecode:cards:\n\nDraw a card.', told: { 'notrecode:cards': 'c1' } }
const latest: KeptSession = { sessionId: 'session-1', account: 'work', instructions, compactWindow: 150_000, outputCap: null }

describe('the session and account a turn starts on', () => {
  it('is the latest marker’s pair when it names one, over the input’s (a wake carried to another account)', () => {
    const onB = { session: 'session-1', account: 'B' } as const
    assert.deepStrictEqual(SessionKept.startOf({ kept: { ...latest, account: 'B' }, sessionId: 'session-1', sessionAccount: 'A' }), onB)
  })

  it('is the input’s pair when the thread has no marker', () => {
    assert.deepStrictEqual(SessionKept.startOf({ kept: null, sessionId: 'session-2', sessionAccount: 'A' }), { session: 'session-2', account: 'A' })
    assert.deepStrictEqual(SessionKept.startOf({ kept: null, sessionId: null, sessionAccount: null }), { session: null, account: null })
  })

  it('keeps a marker whose account is null as null, and does not fall back to the input’s account', () => {
    const anonymous = { ...latest, account: null }
    assert.deepStrictEqual(SessionKept.startOf({ kept: anonymous, sessionId: 'session-1', sessionAccount: 'A' }), { session: 'session-1', account: null })
  })
})

describe('the session a wake or a replay goes on', () => {
  it('is the one the latest marker names, and no other', () => {
    assert.strictEqual(SessionKept.keptFor(latest, 'session-1'), latest)
    assert.isNull(SessionKept.keptFor(latest, 'session-2'))
    assert.isNull(SessionKept.keptFor(latest, null))
    assert.isNull(SessionKept.keptFor(null, 'session-1'))
  })

  it('keeps the documents the session was told, when this attempt told it none', () => {
    assert.deepStrictEqual(SessionKept.keptInstructions({ kept: latest, session: 'session-1', state: null }), instructions)
  })

  it('prefers what this attempt told the session over what the marker kept', () => {
    const told = { system: null, told: { 'notrecode:cards': 'c2' } }
    assert.deepStrictEqual(SessionKept.keptInstructions({ kept: latest, session: 'session-1', state: told }), told)
  })

  it('a new session id inherits none of the documents of the session before it', () => {
    assert.isNull(SessionKept.keptInstructions({ kept: latest, session: 'session-2', state: null }))
  })
})

describe('whether a session marker is written again', () => {
  const marked = { session: 'session-1', account: 'work' }

  it('is not written by a wake that finds the session and account the latest marker names', () => {
    assert.isFalse(SessionKept.markerChanged({ session: 'session-1', account: 'work', marked }))
  })

  it('is written when the account changed', () => {
    assert.isTrue(SessionKept.markerChanged({ session: 'session-1', account: 'home', marked }))
  })

  it('a new session id is written, even when the account is the same', () => {
    assert.isTrue(SessionKept.markerChanged({ session: 'session-2', account: 'work', marked }))
  })

  it('an account A, B, A within one turn is written at each change, the last A included', () => {
    // The turn marks each change, so the marked account follows the events and not the latest marker read at its start.
    const first = { session: 'session-1', account: 'work' }
    assert.isTrue(SessionKept.markerChanged({ session: 'session-1', account: 'home', marked: first }))
    const second = { session: 'session-1', account: 'home' }
    assert.isTrue(SessionKept.markerChanged({ session: 'session-1', account: 'work', marked: second }))
    const third = { session: 'session-1', account: 'work' }
    assert.isFalse(SessionKept.markerChanged({ session: 'session-1', account: 'work', marked: third }))
  })

  it('a turn that starts with no latest marker marks its own session once', () => {
    assert.isTrue(SessionKept.markerChanged({ session: 'session-1', account: 'work', marked: { session: null, account: null } }))
    assert.isFalse(SessionKept.markerChanged({ session: 'session-1', account: 'work', marked: { session: 'session-1', account: 'work' } }))
  })
})
