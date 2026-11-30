import { describe, expect, it } from '@effect/vitest'
import { ThreadSwitchBudget, threadSwitchCheck } from '../src/checks/thread-switch.ts'

/**
 * One record as `bench/perf-budgets-2026-11-25/thread-switch.ts` logs it, trimmed to what this check reads: the message
 * count it seeded, the painted medians per direction, and the budget the script itself states.
 */
const record = (options: { readonly messages: number; readonly toLong: number; readonly toShort: number; readonly budgetMs?: number }) =>
  JSON.stringify({
    at: '2026-11-30T11:00:00.000Z',
    entry: 'cached thread switch (UI): click → the frame drawing the last message',
    longThreadMessages: options.messages,
    switches: 4,
    coldOpenMs: { long: 41.2, short: 30.5 },
    reopenMedianMs: Math.max(options.toLong, options.toShort),
    reopenMinMs: Math.min(options.toLong, options.toShort),
    reopenMaxMs: Math.max(options.toLong, options.toShort),
    reopenSamplesMs: [options.toLong, options.toShort],
    byDirection: {
      toLong: {
        medianMs: options.toLong + 1,
        paintedMedianMs: options.toLong,
        drawnMedianMs: options.toLong - 1,
        minMs: options.toLong,
        maxMs: options.toLong,
        drawnAtLastSwitch: 82,
        samplesMs: [options.toLong],
      },
      toShort: {
        medianMs: options.toShort + 1,
        paintedMedianMs: options.toShort,
        drawnMedianMs: options.toShort - 1,
        minMs: options.toShort,
        maxMs: options.toShort,
        drawnAtLastSwitch: 7,
        samplesMs: [options.toShort],
      },
    },
    budgetMs: options.budgetMs ?? 50,
    withinBudget: { toLong: options.toLong < 50, toShort: options.toShort < 50 },
    uptime: '11:00  up 3 days, load averages: 2.10 2.40 2.60',
  })

/** The script logs the record, then its one-line verdict: the check reads the record and ignores the line. */
const logged = (line: string) => `${line}\nthread switch: to long 25.9 ms, to short 26.1 ms (painted, budget 50 ms; drawn 24.9/25.1 ms): PASS`

/** `parse` either reads a record or says it could not: the test never asserts through a non-null assertion. */
const parsed = (output: string) => {
  const report = ThreadSwitchBudget.parse(output)
  if (report === undefined) throw new Error(`no switch record in: ${output}`)
  return report
}

describe('thread switch budget', () => {
  it('is the periodic check that closes VISION 10.13, and is never skipped for want of a key', () => {
    expect(threadSwitchCheck).toMatchObject({ id: 'web/thread-switch', ledger: '10.13', slow: true })
    expect(threadSwitchCheck.requires.env).toBeUndefined()
  })

  it('fails a 60 ms median against the 50 ms budget, naming both numbers and the direction', () => {
    const verdict = ThreadSwitchBudget.judge({ report: parsed(record({ messages: 200, toLong: 60, toShort: 26 })), budgetMs: 50 })
    expect(verdict.passed).toBe(false)
    expect(verdict.over).toHaveLength(1)
    expect(verdict.over[0]).toContain('200')
    expect(verdict.over[0]).toContain('long')
    expect(verdict.over[0]).toContain('60')
    expect(verdict.over[0]).toContain('50')
  })

  it('passes the recorded 2026-11-25 pair, both directions under budget', () => {
    const verdict = ThreadSwitchBudget.judge({ report: parsed(record({ messages: 1000, toLong: 31.7, toShort: 21.8 })), budgetMs: 50 })
    expect(verdict.passed).toBe(true)
    expect(verdict.over).toEqual([])
    expect(verdict.line).toContain('1000')
    expect(verdict.line).toContain('31.7')
    expect(verdict.line).toContain('21.8')
    expect(verdict.line).toContain('50')
  })

  it('counts a median exactly at the budget as over it: plans/03 states "< 50 ms"', () => {
    expect(ThreadSwitchBudget.judge({ report: parsed(record({ messages: 200, toLong: 50, toShort: 20 })), budgetMs: 50 }).passed).toBe(false)
  })

  it('reads the record out of the log a dev server, a bundler and Playwright also write to', () => {
    const output = [
      'VITE v7.1.0  ready in 412 ms',
      '\u001b[22m\u001b[39mREADY {"url":"http://127.0.0.1:5173/"}',
      logged(record({ messages: 200, toLong: 25.9, toShort: 26.1 })),
    ].join('\n')
    expect(parsed(output)).toEqual({ longThreadMessages: 200, paintedToLongMs: 25.9, paintedToShortMs: 26.1 })
  })

  it('says it read no record when the script died before its first switch', () => {
    expect(ThreadSwitchBudget.parse('Error: the web dev server never printed READY\n    at <anonymous>')).toBeUndefined()
  })
})
