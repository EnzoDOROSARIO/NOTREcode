import { describe, expect, it } from 'vitest'
import type { Note } from '../src/contracts.ts'
import { MemoryScoring } from '../src/scoring.ts'
import { Utf8 } from '../src/utf8.ts'

const now = 1_700_000_000_000
const dayMs = 86_400_000

const note = (overrides: Partial<Note> = {}): Note => ({
  id: 'n1',
  scope: 'project',
  kind: 'project',
  text: 'Postgres migrations live in db/migrate.',
  tags: [],
  project: 'notrecode',
  thread: null,
  redactions: 0,
  createdAt: now,
  ...overrides,
})

describe('query tokens', () => {
  it('keeps identifiers whole and drops stop words', () => {
    expect(MemoryScoring.queryTerms('How do the memory.note and memory_search work?')).toEqual(['memory.note', 'memory_search', 'work'])
    expect(MemoryScoring.queryTerms('the and of')).toEqual([])
  })

  it('builds a quoted FTS5 OR expression, splitting identifiers into their parts', () => {
    expect(MemoryScoring.ftsMatchExpression(MemoryScoring.queryTerms('memory.note path/to/file'))).toBe(
      '"memory.note" OR "memory" OR "note" OR "path/to/file" OR "path" OR "file"',
    )
    expect(MemoryScoring.ftsMatchExpression([])).toBeUndefined()
  })
})

describe('ranking', () => {
  it('decays with age but never below half', () => {
    expect(MemoryScoring.recencyDecay(0)).toBe(1)
    expect(MemoryScoring.recencyDecay(240)).toBeCloseTo(0.75)
    expect(MemoryScoring.recencyDecay(10_000)).toBeGreaterThanOrEqual(0.5)
  })

  it('puts a fresh note above an old one and a correction above a reference at equal match strength', () => {
    const fresh = MemoryScoring.rankNote({ note: note(), now, matchScore: 1 })
    const old = MemoryScoring.rankNote({ note: note({ createdAt: now - 240 * dayMs }), now, matchScore: 1 })
    expect(fresh).toBeGreaterThan(old)
    expect(MemoryScoring.rankNote({ note: note({ kind: 'feedback' }), now, matchScore: 1 })).toBeGreaterThan(
      MemoryScoring.rankNote({ note: note({ kind: 'reference' }), now, matchScore: 1 }),
    )
  })

  it('boosts notes filed from the digest project', () => {
    expect(MemoryScoring.rankNote({ note: note({ project: 'notrecode' }), now, matchScore: 1, project: 'notrecode' })).toBeGreaterThan(
      MemoryScoring.rankNote({ note: note({ project: 'other' }), now, matchScore: 1, project: 'notrecode' }),
    )
  })

  it('leaves equal scores of the same millisecond in the order they were read', () => {
    const left = note({ id: 'a', createdAt: now })
    const right = note({ id: 'b', createdAt: now })
    expect(MemoryScoring.compareRanked({ note: left, score: 1 }, { note: right, score: 1 })).toBe(0)
    expect(MemoryScoring.compareRanked({ note: right, score: 1 }, { note: left, score: 1 })).toBe(0)
    expect(MemoryScoring.compareRanked({ note: right, score: 1 }, { note: left, score: 2 })).toBeGreaterThan(0)
  })

  it('scores the LIKE fallback by coverage and frequency', () => {
    const both = MemoryScoring.likeMatchScore(note({ text: 'Postgres migrations, postgres everywhere' }), ['postgres', 'migrations'])
    const one = MemoryScoring.likeMatchScore(note({ text: 'Postgres is the database' }), ['postgres', 'migrations'])
    expect(both).toBeGreaterThan(one)
    expect(MemoryScoring.likeMatchScore(note({ text: 'unrelated' }), ['postgres'])).toBe(0)
  })
})

describe('digest rendering', () => {
  it('returns nothing when there is no note', () => {
    expect(MemoryScoring.renderDigest({ notes: [], maxBytes: 300 })).toEqual({ text: '', bytes: 0, notes: 0, truncated: false })
  })

  it('keeps whole lines inside the byte budget and reports what it dropped', () => {
    const notes = Array.from({ length: 8 }, (_, index) =>
      note({
        id: `n${index}`,
        text: `Deploy note ${index}: the staging cluster runs behind the shared gateway and rolls back by redeploying the previous tag.`,
      }),
    )
    const digest = MemoryScoring.renderDigest({ notes, maxBytes: 400 })
    expect(digest.bytes).toBeLessThanOrEqual(400)
    expect(Utf8.byteLength(digest.text)).toBe(digest.bytes)
    expect(digest.notes).toBeGreaterThan(0)
    expect(digest.notes).toBeLessThan(notes.length)
    expect(digest.truncated).toBe(true)
    expect(digest.text.startsWith('Memory:')).toBe(true)
    expect(digest.text).not.toContain('{{')
  })

  it('never splits a multi-byte code point or exceeds the budget', () => {
    const wide = MemoryScoring.renderDigest({ notes: [note({ text: '😀'.repeat(500) })], maxBytes: 800 })
    expect(wide.bytes).toBeLessThanOrEqual(800)
    expect(Utf8.byteLength(wide.text)).toBe(wide.bytes)
    expect(wide.text).toContain('😀')
    expect(wide.text).toContain('…')
    const tiny = MemoryScoring.renderDigest({ notes: [note({ text: '😀'.repeat(500) })], maxBytes: 128 })
    expect(tiny.bytes).toBeLessThanOrEqual(128)
    expect(Utf8.byteLength(tiny.text)).toBe(tiny.bytes)
    expect(tiny.text).not.toContain('\uFFFD')
  })
})
