import { assert, describe, it } from '@effect/vitest'
import { Effect, Schema } from 'effect'
import { OxlintReport } from '../../oxlint-report/report.ts'
import { KnipCaps } from '../caps.ts'

const finding = (code: string, line = 1) => ({
  code,
  severity: 'warning',
  message: `${code} message`,
  filename: 'packages/x/src/a.ts',
  labels: [{ span: { line } }],
})

describe('knip caps', () => {
  it('a key above its cap is an overrun, and a key with no cap has cap 0', () => {
    const verdict = KnipCaps.judge({ diagnostics: [finding('a(capped)'), finding('a(capped)'), finding('a(new)')], caps: { 'a(capped)': 1 } })
    assert.deepStrictEqual(verdict.overruns, [
      { rule: 'a(capped)', count: 2, cap: 1 },
      { rule: 'a(new)', count: 1, cap: 0 },
    ])
  })

  it('counts at or under their caps pass; a key below its cap is slack', () => {
    const verdict = KnipCaps.judge({ diagnostics: [finding('a(x)')], caps: { 'a(x)': 1, 'a(fixed)': 3 } })
    assert.deepStrictEqual(verdict.overruns, [])
    assert.deepStrictEqual(verdict.slack, [{ rule: 'a(fixed)', count: 0, cap: 3 }])
  })

  it('--write lowers caps to the counts, never raises them, and drops keys at zero', () => {
    assert.deepStrictEqual(KnipCaps.lowered({ caps: { 'a(x)': 5, 'a(y)': 2, 'a(z)': 1 }, counts: { 'a(x)': 3, 'a(y)': 9 } }), { 'a(x)': 3, 'a(y)': 2 })
  })

  it.effect('decodes an oxlint-shaped JSON report and names each finding by file and line', () =>
    Effect.gen(function* () {
      const report = yield* Schema.decodeUnknownEffect(OxlintReport.fromJson)(JSON.stringify({ diagnostics: [finding('a(x)', 12)], number_of_files: 1 }))
      assert.deepStrictEqual(OxlintReport.findingsOf({ diagnostics: report.diagnostics, rule: 'a(x)' }), ['packages/x/src/a.ts:12 a(x) message'])
    }),
  )
})
