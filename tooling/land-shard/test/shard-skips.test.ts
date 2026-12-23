import { assert, describe, it } from '@effect/vitest'
import { ShardSkips } from '../shard-skips.ts'

/**
 * A test skipped for a tool its host lacks ended green and no verdict said so (emi without `jq`, 2026-12-23). The lines
 * are Vitest 5's own, colors included.
 */
const summary = ' Test Files  2 passed (2)\n      Tests  7 passed | 7 skipped (14)\n'
const files = new Set(['a.test.ts', 'b.test.ts', 'c.test.ts', 'd.test.ts', 'e.test.ts', 'f.test.ts'])

describe('the tests a host skipped', () => {
  it('names a wholly skipped file first, then a partly skipped one, with its host', () => {
    const emi = ` ✓  unit  b.test.ts (9 tests | 2 skipped) 12ms\n ↓  unit  a.test.ts (5 tests | 5 skipped)\n ✓  unit  c.test.ts (1 test) 3ms\n${summary}`
    assert.strictEqual(ShardSkips.note({ logs: [{ host: 'emi', log: emi }], files }), '; skipped tests: a.test.ts 5/5 on emi, b.test.ts 2/9 on emi')
  })

  it('reads the line through its colors and beside failed tests', () => {
    const log =
      ' \u001b[31m❯\u001b[39m \u001b[30m\u001b[42m unit \u001b[49m\u001b[39m a.test.ts \u001b[2m(\u001b[22m\u001b[2m9 tests\u001b[22m\u001b[2m | \u001b[22m\u001b[31m1 failed\u001b[39m\u001b[2m | \u001b[22m\u001b[33m2 skipped\u001b[39m\u001b[2m)\u001b[22m 40ms\n'
    assert.strictEqual(ShardSkips.note({ logs: [{ host: 'm1', log }], files }), '; skipped tests: a.test.ts 2/9 on m1')
  })

  it('leaves out a file another host ran whole, whichever log comes first', () => {
    const skipped = { host: 'emi', log: ' ↓  unit  a.test.ts (5 tests | 5 skipped)\n' }
    const whole = { host: 'm1', log: ' ✓  unit  a.test.ts (5 tests) 80ms\n' }
    assert.strictEqual(ShardSkips.note({ logs: [skipped, whole], files }), '')
    assert.strictEqual(ShardSkips.note({ logs: [whole, skipped], files }), '')
  })

  it('says nothing for a run without skips, or for a line a test printed about a file outside the plan', () => {
    const log = ` ✓  unit  a.test.ts (5 tests) 80ms\n ↓  unit  fixture.test.ts (1 test | 1 skipped)\n${summary}`
    assert.strictEqual(ShardSkips.note({ logs: [{ host: 'm1', log }], files }), '')
  })

  it('counts the files past the fourth', () => {
    const log = [...files].map(file => ` ↓  unit  ${file} (1 test | 1 skipped)\n`).join('')
    assert.match(ShardSkips.note({ logs: [{ host: 'emi', log }], files }), /d\.test\.ts 1\/1 on emi, \+2 more$/u)
  })
})
