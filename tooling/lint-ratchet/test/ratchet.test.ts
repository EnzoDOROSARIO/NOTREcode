import { assert, describe, it } from '@effect/vitest'
import { Effect, Schema } from 'effect'
import { LintRatchet } from '../ratchet.ts'

const finding = (code: string, severity = 'warning', line = 1) => ({
  code,
  severity,
  message: `${code} message`,
  filename: 'packages/x/src/a.ts',
  labels: [{ span: { line } }],
})

describe('lint ratchet', () => {
  it('a warning rule above its cap is an overrun, and a rule with no cap has cap 0', () => {
    const verdict = LintRatchet.judge({
      diagnostics: [finding('a(capped)'), finding('a(capped)'), finding('a(new)')],
      caps: { 'a(capped)': 1 },
    })
    assert.deepStrictEqual(verdict.overruns, [
      { rule: 'a(capped)', count: 2, cap: 1 },
      { rule: 'a(new)', count: 1, cap: 0 },
    ])
    assert.deepStrictEqual(verdict.errors, [])
  })

  it('counts at or under their caps pass; a rule below its cap is slack', () => {
    const verdict = LintRatchet.judge({ diagnostics: [finding('a(x)')], caps: { 'a(x)': 1, 'a(fixed)': 3 } })
    assert.deepStrictEqual(verdict.overruns, [])
    assert.deepStrictEqual(verdict.slack, [{ rule: 'a(fixed)', count: 0, cap: 3 }])
  })

  it('an error fails even when its rule has a cap, and is not counted as a warning', () => {
    const verdict = LintRatchet.judge({ diagnostics: [finding('a(x)', 'error', 7)], caps: { 'a(x)': 5 } })
    assert.strictEqual(verdict.errors.length, 1)
    assert.deepStrictEqual(verdict.counts, {})
  })

  it('--write lowers caps to the counts, never raises them, and drops rules at zero', () => {
    assert.deepStrictEqual(LintRatchet.lowered({ caps: { 'a(x)': 5, 'a(y)': 2, 'a(z)': 1 }, counts: { 'a(x)': 3, 'a(y)': 9 } }), {
      'a(x)': 3,
      'a(y)': 2,
    })
  })

  it.effect('decodes the oxlint JSON report and names each finding by file and line', () =>
    Effect.gen(function* () {
      const report = yield* Schema.decodeUnknownEffect(LintRatchet.reportFromJson)(
        JSON.stringify({ diagnostics: [finding('a(x)', 'warning', 12)], number_of_files: 1 }),
      )
      assert.deepStrictEqual(LintRatchet.findingsOf({ diagnostics: report.diagnostics, rule: 'a(x)' }), ['packages/x/src/a.ts:12 a(x) message'])
    }),
  )
})
