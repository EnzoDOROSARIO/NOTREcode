import { assert, describe, it } from '@effect/vitest'
import { failureLine } from '../src/failure-line.ts'

/**
 * G21, step 25 (plans/work/dogfood-mao-fleet-2026-12-01.md, round 2): a refused landing's note and its
 * `integration.parked` line quoted `lint, fmt failed alone: oxlint: 0 errors, 556 warnings within caps.` — the
 * summary of a *passing* run — while the failure was `over cap: apps/tui files 1 > 0`. The line a person and an
 * automation read has to be the one that failed.
 */

/** The round-2 lint output, in the order `node --run lint` printed it: the passing ratchet summary, then the cap. */
const lintOutput = [
  'oxlint: 0 errors, 556 warnings within caps. 3 cap(s) can go down: run with --write.',
  'over cap: apps/tui files 1 > 0',
  '  parked-probe.ts:1 unused file',
].join('\n')

/** A vitest run that failed one case: the reporter's failing block, then its summary counts. */
const vitestOutput = [
  'FAIL  test/a.test.ts > adds two numbers',
  'AssertionError: expected 3 to be 4',
  '',
  ' Test Files  1 failed (1)',
  '      Tests  1 failed | 2 passed (3)',
].join('\n')

/** A compiler run: two errors, the first one is the failing line. */
const typescriptOutput = ["src/a.ts(12,5): error TS2322: Type 'string' is not assignable to type 'number'.", "src/b.ts(3,1): error TS1005: ';' expected."].join(
  '\n',
)

/** `oxfmt --check`: the files it would rewrite, then the summary that points back `above` at them. */
const oxfmtOutput = ['src/a.ts', 'Format issues found in above 1 files. Run without `--check` to fix.'].join('\n')

describe('failureLine', () => {
  it('quotes the line that failed, not the passing summary printed before it', () => {
    assert.strictEqual(failureLine(lintOutput), 'over cap: apps/tui files 1 > 0')
  })

  it('quotes the failing case of a test run', () => {
    assert.strictEqual(failureLine(vitestOutput), 'FAIL  test/a.test.ts > adds two numbers')
  })

  it('quotes the first error of a compiler run', () => {
    assert.strictEqual(failureLine(typescriptOutput), "src/a.ts(12,5): error TS2322: Type 'string' is not assignable to type 'number'.")
  })

  it('reads a summary that points above at the file it names', () => {
    assert.strictEqual(failureLine(oxfmtOutput), 'src/a.ts')
  })

  it('falls back to the first line when nothing in the output says it failed', () => {
    assert.strictEqual(failureLine('built the package\nwrote dist/index.js'), 'built the package')
  })

  it('has nothing to quote for an empty output', () => {
    assert.strictEqual(failureLine(''), '')
    assert.strictEqual(failureLine('\n  \n'), '')
  })

  it('skips a line whose only counts are zero', () => {
    assert.strictEqual(failureLine('tsc: 0 errors, 0 warnings\nnot ok 3 - refuses a bad base'), 'not ok 3 - refuses a bad base')
  })

  it('keeps the line within the bound the note and the event promise', () => {
    const long = `error TS2322: ${'x'.repeat(900)}`
    assert.strictEqual(failureLine(long).length, 500)
  })
})
