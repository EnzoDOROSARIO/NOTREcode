import { describe, expect, it } from '@effect/vitest'
import accountsScreen from '../src/tui/accounts.ts'

type Quota = {
  state: 'known' | 'unreported' | 'unknown'
  windows: []
  exhausted: boolean
  exhaustedUntil: number | null
  remainingPercent: number | null
  reason: null
  checkedAt: number
}

const detail = (quota: Quota | null, enabled = true) =>
  accountsScreen.rows([{ account: { id: 'claude', kind: 'claude', displayName: 'Claude', host: 'local', enabled }, auth: null, quota }])[0]?.detail

const checkedAt = Date.UTC(2026, 11, 17, 9, 30)

const quota = (remainingPercent: number | null, exhausted = false): Quota => ({
  state: 'known',
  windows: [],
  exhausted,
  exhaustedUntil: null,
  remainingPercent,
  reason: null,
  checkedAt,
})

describe('account quota words', () => {
  it('distinguishes a sliver from zero', () => {
    expect(detail(quota(0.4))).toMatch(/ · <1% left · as of /)
    expect(detail(quota(0))).toMatch(/ · 0% left · as of /)
  })

  it('names an unavailable remaining amount', () => {
    expect(detail(quota(null))).toMatch(/ · remaining amount unavailable · as of /)
  })

  it('says when the reading was taken, so a stale snapshot reads as one', () => {
    expect(detail(quota(24))).toMatch(/ · 24% left · as of 2026-12-17 09:30$/)
  })

  it('a provider refusal that marked the account spent reads as spent until its reset, even over an unknown reading', () => {
    const refused = { ...quota(null, true), state: 'unknown' as const, exhaustedUntil: Date.UTC(2027, 0, 1) }
    expect(detail(refused)).toMatch(/ · quota spent until 2027-01-01 00:00 · as of /)
  })

  it('preserves exhausted, unknown, unread and disabled states', () => {
    expect(detail(quota(0.4, true))).toMatch(/ · quota spent · as of /)
    expect(detail({ ...quota(null), state: 'unknown' })).toMatch(/ · quota unknown · as of /)
    expect(detail({ ...quota(null), state: 'unreported' })).toMatch(/ · quota not reported by CLI · as of /)
    expect(detail({ ...quota(null, true), state: 'unreported' })).toMatch(/ · quota spent · as of /)
    expect(detail(null)).toMatch(/ · quota not read$/)
    expect(detail(quota(0.4), false)).toMatch(/ · <1% left · as of /)
  })
})
