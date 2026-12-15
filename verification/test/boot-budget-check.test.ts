import { describe, expect, it } from '@effect/vitest'
import { BootBudget, bootBudgetCheck } from '../src/checks/boot-budget.ts'

/**
 * The line `verification/acceptance/test/01-minimal-local-cli-boots-fast.test.ts` logs before it asserts, sample list and all, as a
 * loaded machine prints it: the check reads this text and nothing else.
 */
const logged = (opsBest: number, threadsBest: number) =>
  `[12:35:52.940] INFO (#1): ops best ${opsBest} / median ${opsBest + 18} ms [${opsBest},${opsBest + 18}]; threads list best ${threadsBest} / median ${threadsBest + 60} ms [${threadsBest},${threadsBest + 60}]`

/** `parse` either reads a report or says it could not: the test never asserts through a non-null assertion. */
const parsed = (output: string) => {
  const report = BootBudget.parse(output)
  if (report === undefined) throw new Error(`no boot report in: ${output}`)
  return report
}

describe('boot budget', () => {
  it('is the periodic check that closes plans/17 T14, and is never skipped for want of a key', () => {
    expect(bootBudgetCheck).toMatchObject({ id: 'verification/acceptance/boot-budget', ledger: 'T14', cost: 'machine', slow: true })
    expect(bootBudgetCheck.requires.env).toBeUndefined()
  })

  it('fails `threads list best 353 ms` against the 200 ms budget, naming both numbers', () => {
    const verdict = BootBudget.judge({ report: parsed(logged(90, 353)), budgetMs: 200 })
    expect(verdict.passed).toBe(false)
    expect(verdict.over).toHaveLength(1)
    expect(verdict.over[0]).toContain('threads list')
    expect(verdict.over[0]).toContain('353')
    expect(verdict.over[0]).toContain('200')
  })

  it('passes 85 ms and 104 ms against the same budget, and still names every number', () => {
    const verdict = BootBudget.judge({ report: parsed(logged(85, 104)), budgetMs: 200 })
    expect(verdict.passed).toBe(true)
    expect(verdict.over).toEqual([])
    expect(verdict.line).toContain('85')
    expect(verdict.line).toContain('104')
    expect(verdict.line).toContain('200')
  })

  it('counts a boot exactly at the budget as over it: plans/03 states "< 200 ms"', () => {
    const verdict = BootBudget.judge({ report: parsed(logged(200, 120)), budgetMs: 200 })
    expect(verdict.passed).toBe(false)
    expect(verdict.over).toHaveLength(1)
  })

  it('reads both commands out of a log that wraps them in colour codes and other lines', () => {
    const output = [
      '\u001b[22m\u001b[39m RUN v5.1.1 /repo',
      '\u001b[22m\u001b[39m[12:35:52.940] INFO (#1): ops best 250 / median 268 ms [273,265,250]; threads list best 309 / median 375 ms [341,332,309]',
      'Test Files  1 failed (1)',
    ].join('\n')
    expect(parsed(output)).toEqual({ opsBestMs: 250, opsMedianMs: 268, threadsListBestMs: 309, threadsListMedianMs: 375 })
  })

  it('reads the last report when a retry logged one before it', () => {
    expect(parsed(`${logged(400, 500)}\n${logged(85, 104)}`)).toMatchObject({ opsBestMs: 85, threadsListBestMs: 104 })
  })

  it('says it read no report when the file never logged one', () => {
    expect(BootBudget.parse('Test Files  1 failed (1)\nAssertionError: expected true to be false')).toBeUndefined()
  })
})
