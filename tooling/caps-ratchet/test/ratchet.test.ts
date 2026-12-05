import { it } from '@effect/vitest'
import { describe, expect } from 'vitest'
import { increasesOf, resolveBase } from '../ratchet.ts'

const web = 'apps/web/src/bundle-size.ts'
const sdk = 'packages/sdk/test/browser-bundle-size.test.ts'
const dock = 'packages/docklayout/test/bundle-size.ts'

const cases = [
  {
    file: web,
    before: 'export const webBudgets = { entryGzipBytes: 64_000, initialGzipBytes: 320_000 } as const',
    after: 'export const webBudgets = { entryGzipBytes: 65_000, initialGzipBytes: 319_000 } as const',
    key: 'entryGzipBytes',
    old: 64_000,
    next: 65_000,
  },
  { file: sdk, before: 'const budgetGzipBytes = 73_000', after: 'const budgetGzipBytes = 74_000', key: 'budgetGzipBytes', old: 73_000, next: 74_000 },
  {
    file: dock,
    before: 'export const layoutBudgets = { eagerGzipBytes: 5000, bodyGzipBytes: 17_200 } as const',
    after: 'export const layoutBudgets = { eagerGzipBytes: 5000, bodyGzipBytes: 17_300 } as const',
    key: 'bodyGzipBytes',
    old: 17_200,
    next: 17_300,
  },
  ...['tooling/knip/caps.json', 'tooling/lint-ratchet/caps.json', 'verification/features/caps.json'].map(file => ({
    file,
    before: '{"other":3}',
    after: '{"new":2,"other":1}',
    key: 'new',
    old: 0,
    next: 2,
  })),
]

describe('budget and cap ratchet', () => {
  it.each(cases)('detects just the increases in $file', entry => {
    expect(increasesOf(entry)).toEqual([`${entry.file}: ${entry.key} ${entry.old} → ${entry.next}`])
    expect(increasesOf({ file: entry.file, before: entry.after, after: entry.after })).toEqual([])
  })

  it('checks eager-only docklayout budgets, including the transition from two fields', () => {
    const before = 'export const layoutBudgets = { eagerGzipBytes: 32_300 } as const'
    const after = 'export const layoutBudgets = { eagerGzipBytes: 32_451 } as const'
    const historical = 'export const layoutBudgets = { eagerGzipBytes: 32_300, bodyGzipBytes: 17_200 } as const'
    const increase = [`${dock}: eagerGzipBytes 32300 → 32451`]
    expect(increasesOf({ file: dock, before, after })).toEqual(increase)
    expect(increasesOf({ file: dock, before: historical, after })).toEqual(increase)
  })

  it('fails closed when a tracked budget declaration stops being readable', () => {
    expect(() => increasesOf({ file: sdk, before: 'const budgetGzipBytes = 73_000', after: 'const budgetGzipBytes = measure()' })).toThrow(sdk)
  })
})

describe('the base a budget history starts from', () => {
  const tip = 'b'.repeat(40)
  const parent = 'a'.repeat(40)

  it('keeps a base the event named, as a pull request and a push both do', () => {
    expect(resolveBase({ base: parent, tip, parentOfTip: undefined })).toBe(parent)
  })

  it('falls back to the parent of the tip on a dispatch or a schedule, never to nothing', () => {
    // `BUDGET_BASE` is empty on workflow_dispatch and on a schedule: the run must compare against the previous commit.
    expect(resolveBase({ base: '', tip, parentOfTip: parent })).toBe(parent)
    expect(resolveBase({ base: undefined, tip, parentOfTip: parent })).toBe(parent)
  })

  it('refuses a short or unknown base instead of passing silently', () => {
    expect(resolveBase({ base: 'deadbeef', tip, parentOfTip: parent })).toBe(parent)
    expect(() => resolveBase({ base: '', tip, parentOfTip: undefined })).toThrow(/No previous commit/)
  })
})
