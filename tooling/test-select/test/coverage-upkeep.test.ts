import { describe, expect, it } from 'vitest'
import { CoverageUpkeep, type Store } from '../coverage-upkeep.ts'

const shared: Store['modules'][number] = ['packages/a/src/shared.ts', { blob: 'shared-1', opaque: 'no parser' }]
const own: Store['modules'][number] = ['packages/a/src/own.ts', { blob: 'own-1', opaque: 'no parser' }]
const store: Store = {
  version: 1,
  sha: 'old',
  modules: [own, shared],
  files: { 'a.test.ts': { passed: true, modules: [0, 1] }, 'b.test.ts': { passed: true, modules: [1] } },
}

describe('the coverage rows main keeps', () => {
  it('drops the rows of the files the commits since selected, and the module records only they named', () => {
    expect(CoverageUpkeep.rows({ sha: 'new', from: [store], keep: file => file !== 'a.test.ts' })).toEqual({
      version: 1,
      sha: 'new',
      modules: [shared],
      files: { 'b.test.ts': { passed: true, modules: [0] } },
    })
  })

  it('takes a file’s newest row and keeps one copy of a record two runs share', () => {
    const newer: Store['modules'][number] = ['packages/a/src/own.ts', { blob: 'own-2', opaque: 'no parser' }]
    const next = CoverageUpkeep.rows({
      sha: 'old',
      from: [store, { version: 1, modules: [shared, newer], files: { 'a.test.ts': { passed: false, modules: [0, 1] } } }],
      keep: () => true,
    })
    expect(next.modules).toEqual([shared, newer])
    expect(next.files).toEqual({ 'a.test.ts': { passed: false, modules: [0, 1] }, 'b.test.ts': { passed: true, modules: [0] } })
  })

  it('drops a row that names a record its store lacks', () => {
    const torn = { ...store, files: { 'a.test.ts': { passed: true, modules: [0, 7] } } }
    expect(CoverageUpkeep.rows({ sha: 'new', from: [torn], keep: () => true }).files).toEqual({})
  })
})

describe('the files recorded next', () => {
  const pick = (budgetSeconds: number, known: ReadonlyArray<string> = []) =>
    CoverageUpkeep.pick({
      universe: ['narrow.test.ts', 'wide.test.ts', 'slow.test.ts', 'unrecorded.test.ts'],
      known: new Set(known),
      loaded: new Map([
        ['narrow.test.ts', 3],
        ['wide.test.ts', 900],
        ['slow.test.ts', 800],
      ]),
      secondsOf: file => (file === 'slow.test.ts' ? 50 : 2),
      budgetSeconds,
    })

  it('takes the files that load the most first and passes over one that does not fit', () => {
    expect(pick(10)).toEqual(['wide.test.ts', 'narrow.test.ts'])
    expect(pick(100)).toEqual(['wide.test.ts', 'slow.test.ts', 'narrow.test.ts'])
  })

  it('never takes a file that has a row, and reaches one larger than the budget once it is first', () => {
    expect(pick(10, ['wide.test.ts', 'narrow.test.ts'])).toEqual(['slow.test.ts'])
  })
})
