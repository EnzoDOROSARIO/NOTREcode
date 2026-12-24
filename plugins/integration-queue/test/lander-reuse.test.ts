import { describe, expect, it } from '@effect/vitest'
import { LanderReuse } from '../src/lander-reuse.ts'

const unit = (task: string, key: string, hit?: string) => JSON.stringify({ task, key, ok: true, ...(hit === undefined ? {} : { hit }), millis: 0, detail: 'x' })
const line = (logs: Readonly<Record<string, string>>, ranFiles: ReadonlyArray<string> = [], servedFiles = 0) =>
  LanderReuse.line({ logs: new Map(Object.entries(logs)), ranFiles, servedFiles, node: 'v24.22.3' })

describe('the reuse count of a verdict line', () => {
  it('counts packages, steps and test files, reused and in all', () => {
    const typecheck = [unit('typecheck a', '1', 'local:x'), unit('typecheck b', '2'), unit('typecheck', '-')].join('\n')
    expect(
      line({ typecheck, lint: 'lint: all 7 steps green', fmt: unit('fmt-check', '3', 'local:x') }, ['a.test.ts', 'b.test.ts', 'c.system.test.ts'], 5),
    ).toBe('reused 7 of 12 checks (typecheck 1 of 2, lint 0 of 1, fmt 1 of 1, test files 5 of 7, system files 0 of 1); gate on Node v24.22.3')
  })

  it('leaves out a step the change does not reach, and counts a step a re-gate reused', () => {
    expect(line({ lint: 'steps: skipped (docs only)\n', regen: 'regate: reused (green on the refused tree)\n', tests: 'regate: reused (same)\n' })).toBe(
      'reused 2 of 2 checks (regen 1 of 1, test files 1 of 1); gate on Node v24.22.3',
    )
  })

  it('says 0 of 0 for a gate that left no log, never a made-up count', () => {
    expect(line({})).toBe('reused 0 of 0 checks; gate on Node v24.22.3')
  })
})
