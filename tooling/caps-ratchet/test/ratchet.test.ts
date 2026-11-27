import { it } from '@effect/vitest'
import { describe, expect } from 'vitest'
import { increasesOf } from '../ratchet.ts'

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

  it('fails closed when a tracked budget declaration stops being readable', () => {
    expect(() => increasesOf({ file: sdk, before: 'const budgetGzipBytes = 73_000', after: 'const budgetGzipBytes = measure()' })).toThrow(sdk)
  })
})
