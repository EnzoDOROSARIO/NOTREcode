import { describe, expect, it } from 'vitest'
import { decideSweep } from '../sweep.ts'

describe('sweep decision', () => {
  const base = { owner: 'session', alive: false, now: 1_000_000, lastActivity: 400_000 } as const
  it('allows only a known dead session after grace', () => {
    expect(decideSweep(base)).toBe('eligible')
    expect(decideSweep({ ...base, lastActivity: 400_001 })).toBe('keep')
    expect(decideSweep({ ...base, alive: true })).toBe('keep')
  })
  it('fails safe on uncertain ownership, status, or timestamps', () => {
    expect(decideSweep({ ...base, owner: null })).toBe('keep')
    expect(decideSweep({ ...base, owner: '_lander' })).toBe('keep')
    expect(decideSweep({ ...base, owner: ' _lander ' })).toBe('keep')
    expect(decideSweep({ ...base, owner: ' session ' })).toBe('keep')
    expect(decideSweep({ ...base, alive: null })).toBe('keep')
    expect(decideSweep({ ...base, lastActivity: null })).toBe('keep')
    expect(decideSweep({ ...base, lastActivity: NaN })).toBe('keep')
    expect(decideSweep({ ...base, now: Infinity })).toBe('keep')
    expect(decideSweep({ ...base, lastActivity: 1_000_001 })).toBe('keep')
  })
})
