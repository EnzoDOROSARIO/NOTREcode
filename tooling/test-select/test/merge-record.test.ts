import { describe, expect, it } from 'vitest'
import { mergeRecord, mergeResults } from '../merge-record.ts'

/**
 * A gate's run records the files it ran; the lander folds the ones its map lacks back in, so a test file added since
 * main-check's last full run is recorded after its first gate instead of running on every gate (2026-12-13: a Dec 8 map
 * left 201 unit files unrecorded on a docs fold).
 */
const map = {
  version: 2,
  projects: { unit: { modules: ['a.ts', 'a.test.ts'], files: { 'a.test.ts': { deps: [1, 0] } } } },
}

const run = {
  projects: {
    unit: {
      modules: ['b.test.ts', 'a.ts', 'z.ts', 'a.test.ts'],
      files: { 'b.test.ts': { deps: [0, 1, 2] }, 'a.test.ts': { deps: [3, 2] } },
    },
  },
}

describe('merge-record', () => {
  it('takes the rows the map lacks, re-interning their modules', () => {
    const merged = mergeRecord({ into: map, from: run })
    expect(merged.taken).toStrictEqual(['unit:b.test.ts'])
    const unit = merged.record.projects['unit']
    expect(unit?.modules).toStrictEqual(['a.ts', 'a.test.ts', 'b.test.ts', 'z.ts'])
    expect(unit?.files['b.test.ts']?.deps.map(at => unit.modules[at])).toStrictEqual(['b.test.ts', 'a.ts', 'z.ts'])
  })

  it('keeps the row the map has: a gate runs an unlanded line, main-check replaces known rows', () => {
    const unit = mergeRecord({ into: map, from: run }).record.projects['unit']
    expect(unit?.files['a.test.ts']?.deps.map(at => unit.modules[at])).toStrictEqual(['a.test.ts', 'a.ts'])
  })

  it('folds the durations of the new files only', () => {
    const merged = mergeResults({
      into: { projects: { unit: { files: { 'a.test.ts': { duration: 100 } } } } },
      from: { projects: { unit: { files: { 'a.test.ts': { duration: 9 }, 'b.test.ts': { duration: 40 } } } } },
    })
    expect(merged.projects['unit']?.files).toStrictEqual({ 'a.test.ts': { duration: 100 }, 'b.test.ts': { duration: 40 } })
  })
})
