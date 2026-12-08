import { assert, describe, it } from '@effect/vitest'
import { advise, formatAdvise } from '../src/test-advise.ts'
import type { FileTrace } from '../src/test-select.ts'

/** One test file's traced reads, as `reads.json` records them. */
const trace = (input: {
  readonly read?: ReadonlyArray<string>
  readonly listed?: ReadonlyArray<string>
  readonly probed?: ReadonlyArray<string>
}): FileTrace => ({
  read: [...(input.read ?? [])],
  listed: [...(input.listed ?? [])],
  probed: [...(input.probed ?? [])],
})

describe('advise', () => {
  it('ranks an input shared by every test above one a single test reads, by their recorded seconds', () => {
    const traces = new Map([
      ['a.test.ts', trace({ read: ['packages/kernel/src/index.ts', 'apps/web/src/a.ts'] })],
      ['b.test.ts', trace({ read: ['packages/kernel/src/index.ts'], probed: ['apps/web/src/b.ts'] })],
      ['c.test.ts', trace({ read: ['packages/kernel/src/index.ts'] })],
    ])
    const rows = advise({ traces, durations: { 'a.test.ts': 10, 'b.test.ts': 20, 'c.test.ts': 30 } })
    assert.deepStrictEqual(rows[0], { path: 'packages/kernel/src/index.ts', files: 3, seconds: 60 })
    assert.deepStrictEqual(rows[1], { path: 'apps/web/src/b.ts', files: 1, seconds: 20 })
    assert.deepStrictEqual(rows[2], { path: 'apps/web/src/a.ts', files: 1, seconds: 10 })
  })

  it('counts a file a test probed as its input, and a listed folder stands for everything under it', () => {
    const traces = new Map([
      ['a.test.ts', trace({ probed: ['data/x.json'], listed: ['docs'] })],
      ['b.test.ts', trace({ listed: ['docs'] })],
    ])
    const rows = advise({ traces, durations: { 'a.test.ts': 1, 'b.test.ts': 1 } })
    assert.deepStrictEqual(new Set(rows.map(row => row.path)), new Set(['data/x.json', 'docs']))
    assert.deepStrictEqual(
      rows.find(row => row.path === 'docs'),
      { path: 'docs', files: 2, seconds: 2 },
    )
  })

  it('times a file no full run recorded at the budget default, never zero', () => {
    const traces = new Map([['a.test.ts', trace({ read: ['src/unknown.ts'] })]])
    assert.deepStrictEqual(advise({ traces, durations: {} }), [{ path: 'src/unknown.ts', files: 1, seconds: 3 }])
  })

  it('breaks a tie by the test count, then the path, so two runs of the same record read the same', () => {
    const traces = new Map([
      ['a.test.ts', trace({ read: ['z.ts', 'b.ts'] })],
      ['b.test.ts', trace({ read: ['z.ts'], probed: ['c.ts'] })],
    ])
    const rows = advise({ traces, durations: {} })
    assert.deepStrictEqual(
      rows.map(row => [row.path, row.files]),
      [
        ['z.ts', 2],
        ['b.ts', 1],
        ['c.ts', 1],
      ],
    )
  })

  it('prints the 20 costliest inputs and says how many the record holds', () => {
    const traces = new Map(Array.from({ length: 25 }, (_, index) => [`t${String(index)}.test.ts`, trace({ read: [`src/${String(index)}.ts`] })]))
    const durations = Object.fromEntries(Array.from({ length: 25 }, (_, index) => [`t${String(index)}.test.ts`, index]))
    const rows = advise({ traces, durations })
    const table = formatAdvise(rows)
    assert.include(table, 'src/24.ts')
    assert.notInclude(table, 'src/4.ts')
    assert.include(table, '25 inputs read by the unit project')
  })
})
