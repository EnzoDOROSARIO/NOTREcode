import { describe, expect, it } from '@effect/vitest'
import { accountsScreen } from '../src/app/screens/accounts.ts'

const detail = (quota: { state: 'known' | 'unknown'; windows: []; exhausted: boolean; remainingPercent: number | null; reason: null } | null, enabled = true) =>
  accountsScreen.rows([{ account: { id: 'claude', kind: 'claude', displayName: 'Claude', host: 'local', enabled }, auth: null, quota }])[0]?.detail

const quota = (remainingPercent: number | null, exhausted = false) => ({
  state: 'known' as const,
  windows: [] as [],
  exhausted,
  remainingPercent,
  reason: null,
})

describe('account quota words', () => {
  it('distinguishes a sliver from zero', () => {
    expect(detail(quota(0.4))).toMatch(/ · <1% left$/)
    expect(detail(quota(0))).toMatch(/ · 0% left$/)
  })

  it('names an unavailable remaining amount', () => {
    expect(detail(quota(null))).toMatch(/ · remaining amount unavailable$/)
  })

  it('preserves exhausted, unknown, unread and disabled states', () => {
    expect(detail(quota(0.4, true))).toMatch(/ · quota spent$/)
    expect(detail({ ...quota(null), state: 'unknown' })).toMatch(/ · quota unknown$/)
    expect(detail(null)).toMatch(/ · quota not read$/)
    expect(detail(quota(0.4), false)).toMatch(/ · <1% left$/)
  })
})
