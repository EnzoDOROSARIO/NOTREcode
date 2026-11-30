import { describe, expect, it } from '@effect/vitest'
import { StartupBudgets } from '../src/checks/startup.ts'

/** The failing-first fixture of plans/17 T1: the same measurement, a median either side of the 50 ms warm budget. */
const warmStart = (median: number) =>
  StartupBudgets.judge({ metric: 'mao --version, warm start', runtime: 'bun', median, unit: 'ms', budget: StartupBudgets.budgets.bun.warmStartMs })

describe('startup budgets', () => {
  it('fails a 52 ms median against the 50 ms warm budget, naming both numbers', () => {
    const verdict = warmStart(52)
    expect(verdict.over).toBe(true)
    expect(verdict.line).toContain('52')
    expect(verdict.line).toContain('50')
  })

  it('passes a 48 ms median against the same budget, and names both numbers too', () => {
    const verdict = warmStart(48)
    expect(verdict.over).toBe(false)
    expect(verdict.line).toContain('48')
    expect(verdict.line).toContain('50')
  })

  it('counts a median exactly at the budget as over it: plans/03 states "< 50 ms"', () => {
    expect(warmStart(50).over).toBe(true)
  })

  it('never fails a measurement plans/03 states no budget for', () => {
    const verdict = StartupBudgets.judge({ metric: 'mao threads list, warm start', runtime: 'node', median: 900, unit: 'ms' })
    expect(verdict.over).toBe(false)
    expect(verdict.line).toContain('recorded')
  })

  it('gates the Bun binary on the warm-start row plans/17 T1 tracks, and records the Node bundle instead', () => {
    expect(StartupBudgets.budgets.bun.warmStartMs).toBe(50)
    expect(StartupBudgets.budgets.node.warmStartMs).toBeUndefined()
  })

  it('holds each artifact to the memory ceilings plans/03 names for it', () => {
    expect(StartupBudgets.budgets.node).toMatchObject({ versionPeakMb: 45, threadsListPeakMb: 65, idleMb: 80 })
    expect(StartupBudgets.budgets.bun).toMatchObject({ versionPeakMb: 70, threadsListPeakMb: 90, idleMb: 115 })
  })

  it('lists only the gated misses of a run', () => {
    const verdicts = [
      warmStart(52),
      StartupBudgets.judge({ metric: 'mao repl idle memory', runtime: 'node', median: 63, unit: 'MB', budget: StartupBudgets.budgets.node.idleMb }),
      StartupBudgets.judge({ metric: 'mao threads list, warm start', runtime: 'node', median: 258, unit: 'ms' }),
    ]
    expect(StartupBudgets.misses(verdicts).map(verdict => verdict.metric)).toEqual(['mao --version, warm start'])
  })
})

describe('startup budget samples', () => {
  it('takes the median of an even number of samples as the mean of the middle two', () => {
    expect(StartupBudgets.median([48, 52, 60, 40])).toBe(50)
  })

  it('reads both memory numbers macOS `time -l` writes, in bytes', () => {
    const report = ['        933888  maximum resident set size', '        786600  peak memory footprint'].join('\n')
    const memory = StartupBudgets.peakMemory(report)
    expect(Math.round(memory.rssMb)).toBe(1)
    expect(Math.round(memory.footprintMb)).toBe(1)
  })

  it("reads GNU time's resident set in kilobytes", () => {
    expect(Math.round(StartupBudgets.peakMemory('Maximum resident set size (kbytes): 46080').rssMb)).toBe(45)
  })

  it("reads `footprint -p`'s phys_footprint line in MB", () => {
    expect(StartupBudgets.footprint('    phys_footprint: 132 MB')).toBe(132)
  })
})
