import { describe, expect, it } from '@effect/vitest'
import { Schema } from 'effect'
import { compareLedger, machineKey, MemoryEntry } from '../src/memory/ledger.ts'

const stats = (median: number) => ({ median, min: median - 1, max: median + 1 })

const entry = (options: {
  readonly at: string
  readonly commit: string
  readonly machine?: string
  readonly scenario?: string
  readonly variant?: string
  readonly median: number
}) => ({
  schema: 1 as const,
  at: options.at,
  commit: options.commit,
  dirty: false,
  version: '0.0.0-test',
  machine: options.machine ?? 'Mac16,1-24gb-darwin-arm64',
  cpu: 'Apple M4',
  node: 'v24.11.1',
  load1: 1,
  scenario: options.scenario ?? 'repl.idle',
  variant: options.variant ?? 'node',
  runs: 5,
  footprintMb: stats(options.median),
  rssMb: stats(options.median),
})

const machine = { model: 'Mac16,1', memBytes: 24 * 2 ** 30, platform: 'darwin', arch: 'arm64' }

describe('memory ledger', () => {
  it('names a machine from its model, memory, platform and arch', () => {
    expect(machineKey(machine)).toBe('Mac16,1-24gb-darwin-arm64')
  })

  it('flags a 12 MB, 12 % regression against the last other commit on the same machine', () => {
    const ledger = [entry({ at: '2026-11-25T00:00:00.000Z', commit: 'aaaaaaaaaaaa', median: 100 })]
    const candidate = [entry({ at: '2026-11-26T00:00:00.000Z', commit: 'bbbbbbbbbbbb', median: 112 })]
    const rows = compareLedger({ ledger, candidate })
    expect(rows).toHaveLength(1)
    expect(rows[0]).toMatchObject({ baseline: 100, current: 112, deltaMb: 12, regressed: true })
  })

  it('does not flag a 4 MB regression even when it is +13 %', () => {
    const ledger = [entry({ at: '2026-11-25T00:00:00.000Z', commit: 'aaaaaaaaaaaa', median: 30 })]
    const candidate = [entry({ at: '2026-11-26T00:00:00.000Z', commit: 'bbbbbbbbbbbb', median: 34 })]
    expect(compareLedger({ ledger, candidate })[0]).toMatchObject({ deltaMb: 4, regressed: false })
  })

  it('does not flag a 8 MB regression that stays below 10 %', () => {
    const ledger = [entry({ at: '2026-11-25T00:00:00.000Z', commit: 'aaaaaaaaaaaa', median: 100 })]
    const candidate = [entry({ at: '2026-11-26T00:00:00.000Z', commit: 'bbbbbbbbbbbb', median: 108 })]
    expect(compareLedger({ ledger, candidate })[0]).toMatchObject({ deltaMb: 8, regressed: false })
  })

  it('records a candidate from another machine without a baseline', () => {
    const ledger = [entry({ at: '2026-11-25T00:00:00.000Z', commit: 'aaaaaaaaaaaa', median: 100 })]
    const candidate = [entry({ at: '2026-11-26T00:00:00.000Z', commit: 'bbbbbbbbbbbb', machine: 'other-64gb-linux-x64', median: 300 })]
    const rows = compareLedger({ ledger, candidate })
    expect(rows).toHaveLength(1)
    expect(rows[0]?.baseline).toBeUndefined()
    expect(rows[0]).toMatchObject({ current: 300, regressed: false })
  })

  it('rejects a ledger line without footprintMb', () => {
    const { footprintMb: _dropped, ...withoutFootprint } = entry({ at: '2026-11-26T00:00:00.000Z', commit: 'bbbbbbbbbbbb', median: 100 })
    expect(Schema.decodeUnknownSync(MemoryEntry)(entry({ at: '2026-11-26T00:00:00.000Z', commit: 'bbbbbbbbbbbb', median: 100 }))).toBeDefined()
    expect(() => Schema.decodeUnknownSync(MemoryEntry)(withoutFootprint)).toThrow()
  })
})
