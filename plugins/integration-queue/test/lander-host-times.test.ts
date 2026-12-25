import { assert, describe, it } from '@effect/vitest'
import { Record } from 'effect'
import { LanderHostTimes } from '../src/lander-host-times.ts'

/** What a unit test file costs on the gate's own host (^t6wq4hzn): which runs a gate keeps, and the price they give. */

const listing = ['100644 aaa 0\ta.test.ts', '100644 bbb 0\tb.test.ts', '100644 ccc 0\tc.test.ts'].join('\n')
const hosts = '# name target\nhere local 22 4 1 1.0\nthere there 22 4 1 1.0\n'
const shared = (files: globalThis.Record<string, number>) => JSON.stringify({ projects: { unit: { files: Record.map(files, duration => ({ duration })) } } })
const gate = (file: string, ms: number, blob = 'aaa') => `${file}\t${ms}\t${blob}\n`
const price = (input: { readonly gates: ReadonlyArray<string>; readonly files?: globalThis.Record<string, number> }) => {
  const { results, slow } = LanderHostTimes.price({ shared: shared(input.files ?? {}), gates: input.gates, listing, maxSeconds: 90 })

  return { results, slow }
}

describe('the runs a gate keeps', () => {
  it('keeps the green files that ran here, each with the content it ran', () => {
    const log = [
      ' ✓ a.test.ts (2 tests) 1.5s',
      ' ❯ b.test.ts (2 tests | 1 failed) 40ms',
      ' ↓ c.test.ts (2 tests | 2 skipped)',
      ' ✓ no-file-of-the-tree.test.ts (1 test) 5ms',
    ].join('\n')
    assert.deepStrictEqual(LanderHostTimes.rows({ logs: [log], hosts, listing }), ['a.test.ts\t1500\taaa'])
  })

  it('leaves out what another host ran, a shard it took over included', () => {
    const log = [
      '=== shard here',
      '=== batch 1 here 1 files',
      ' ✓ a.test.ts (2 tests) 10ms',
      '=== retry there',
      ' ✓ b.test.ts (2 tests) 20ms',
      '=== shard there',
      ' ✓ c.test.ts (2 tests) 30ms',
    ].join('\n')
    assert.deepStrictEqual(LanderHostTimes.rows({ logs: [log], hosts, listing }), ['a.test.ts\t10\taaa'])
  })

  it('takes the last answer of a file that ran twice', () => {
    const rows = (first: string, last: string) => LanderHostTimes.rows({ logs: [first, last], hosts, listing })
    const green = ' ✓ a.test.ts (2 tests) 10ms'
    const red = ' ❯ a.test.ts (2 tests | 1 failed) 20ms'
    assert.deepStrictEqual(rows(green, red), [])
    assert.deepStrictEqual(rows(red, green), ['a.test.ts\t10\taaa'])
  })
})

describe('the price of a file', () => {
  it('is the median of its last five runs here', () => {
    const gates = [9, 5, 7, 1, 3, 100, 100].map(ms => gate('a.test.ts', ms))
    assert.strictEqual(price({ gates, files: { 'a.test.ts': 40 } }).results, shared({ 'a.test.ts': 5 }))
  })

  it('is the lower of one or two runs, and at most the cap', () => {
    assert.strictEqual(price({ gates: [gate('a.test.ts', 9), gate('a.test.ts', 4)] }).results, shared({ 'a.test.ts': 4 }))
    assert.deepStrictEqual(price({ gates: [gate('a.test.ts', 195_000)] }), { results: shared({ 'a.test.ts': 90_000 }), slow: [] })
  })

  it('is the shared time, at most the cap, for a file with no run here', () => {
    assert.strictEqual(price({ gates: [], files: { 'a.test.ts': 40, 'b.test.ts': 296_000 } }).results, shared({ 'a.test.ts': 40, 'b.test.ts': 90_000 }))
  })

  it('goes over the cap, and names the file, only with three runs here', () => {
    const gates = [gate('a.test.ts', 120_000), gate('a.test.ts', 100_000), gate('a.test.ts', 5000)]
    assert.deepStrictEqual(price({ gates }), { results: shared({ 'a.test.ts': 100_000 }), slow: ['a.test.ts 100 3'] })
  })

  it('forgets the runs of an earlier content', () => {
    const gates = [120_000, 120_000, 120_000].map(ms => gate('a.test.ts', ms, 'old'))
    assert.deepStrictEqual(price({ gates, files: { 'a.test.ts': 40 } }), { results: shared({ 'a.test.ts': 40 }), slow: [] })
  })
})
