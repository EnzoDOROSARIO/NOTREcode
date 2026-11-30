/**
 * The comparison behind `apps/cli/bench/context-token-error.ts`: CX3's question asked of hand-written pairs, so the
 * arithmetic and the refusals are proved offline and no provider is called.
 *
 * Each sample names the request it came from (model, `through`, prefix hash, run id), which is what lets a test show
 * that two different requests are refused instead of averaged: an estimate and a usage that disagree on any of them
 * would silently report a tokenizer's difference as the estimator's error.
 */
import { assert, describe, it } from '@effect/vitest'
import {
  type Capture,
  compare,
  compareCapture,
  type ContextEstimate,
  type FirstCallUsage,
  renderReport,
  type UnknownReason,
} from '../bench/context-token-error.ts'

/** Eight sections whose tokens add up to `tokens`, in the order `agent.context.breakdown` reports them. */
const sections = (tokens: number): ContextEstimate['sections'] => {
  const system = Math.round(tokens * 0.1)
  const instructions = Math.round(tokens * 0.2)
  const tools = Math.round(tokens * 0.3)
  return [
    { section: 'system', tokens: system },
    { section: 'instructions', tokens: instructions },
    { section: 'memory', tokens: 0 },
    { section: 'mode', tokens: 0 },
    { section: 'threads', tokens: 0 },
    { section: 'tools', tokens: tools },
    { section: 'history', tokens: tokens - system - instructions - tools },
    { section: 'attachments', tokens: 0 },
  ]
}

const estimateOf = (tokens: number): ContextEstimate => ({
  model: 'anthropic/claude-haiku-4-5',
  estimatedTokens: tokens,
  sections: sections(tokens),
  through: 7,
  prefixHash: '0f2a',
  wouldCompact: false,
})

const usageOf = (inputTokens: number): FirstCallUsage => ({
  model: 'anthropic/claude-haiku-4-5',
  inputTokens,
  measured: true,
  attempts: 1,
  calls: 1,
  estimatedCalls: 0,
  runId: 'run-1',
  through: 7,
  prefixHash: '0f2a',
})

describe('comparing an agent.context estimate with the usage of the same request', () => {
  it('reads 100 estimated against 125 actual as 20 % outside the bound', () => {
    const verdict = compare({ label: '2026-11-30 haiku', estimate: estimateOf(100), usage: usageOf(125) })
    assert.strictEqual(verdict._tag, 'measured')
    if (verdict._tag !== 'measured') return
    assert.strictEqual(verdict.estimated, 100)
    assert.strictEqual(verdict.actual, 125)
    assert.strictEqual(verdict.errorPercent, 20, '25 of 125 is 20 %')
    assert.strictEqual(verdict.ratio, 1.25, 'the provider counted 1.25 tokens per estimated one')
    assert.isFalse(verdict.withinBound, "20 % is outside CX3's 15 %")
  })

  it('divides by what the provider billed, never by the estimate', () => {
    const verdict = compare({ label: 'denominator', estimate: estimateOf(100), usage: usageOf(125) })
    if (verdict._tag !== 'measured') return assert.fail(`a comparable pair is measured, got ${verdict._tag}`)
    assert.notStrictEqual(verdict.errorPercent, 25, '25 is 25/100: the estimate is not the denominator')
    assert.strictEqual(verdict.errorPercent, 20)
    const under = compare({ label: 'under', estimate: estimateOf(125), usage: usageOf(100) })
    if (under._tag !== 'measured') return assert.fail(`a comparable pair is measured, got ${under._tag}`)
    assert.strictEqual(under.errorPercent, 25, 'overestimating by 25 counts against the 100 the provider billed')
    assert.isFalse(under.withinBound)
  })

  it('keeps the bound a parameter, so 20 % inside a wider one is reported as inside', () => {
    const sample = { label: 'wide', estimate: estimateOf(100), usage: usageOf(125) }
    const strict = compare(sample)
    const wide = compare(sample, 20)
    if (strict._tag !== 'measured' || wide._tag !== 'measured') return assert.fail('both comparisons are measured')
    assert.isFalse(strict.withinBound, "the default bound is CX3's 15 %")
    assert.isTrue(wide.withinBound, 'exactly the bound is inside it')
    assert.strictEqual(strict.errorPercent, wide.errorPercent, 'the bound moves the verdict, not the measurement')
  })

  it('calls a missing, zero or unmeasured usage unmeasurable instead of a pass', () => {
    const cases: ReadonlyArray<readonly [string, FirstCallUsage | null, UnknownReason]> = [
      ['no first call', null, 'no-first-call'],
      ['zero actual', usageOf(0), 'zero-actual'],
      ['provider reported nothing', { ...usageOf(120), measured: false }, 'unmeasured-usage'],
      ['retried', { ...usageOf(120), attempts: 2 }, 'retried'],
      ['two calls in the window', { ...usageOf(120), calls: 2 }, 'not-one-call'],
      ['an estimated call in the window', { ...usageOf(120), estimatedCalls: 1 }, 'estimated-calls'],
    ]
    for (const [label, usage, reason] of cases) {
      const verdict = compare({ label, estimate: estimateOf(120), usage })
      assert.strictEqual(verdict._tag, 'unknown', `${label} is unmeasurable`)
      if (verdict._tag !== 'unknown') continue
      assert.strictEqual(verdict.reason, reason, label)
    }
  })

  it('refuses a pair whose two sides are not one request', () => {
    const cases: ReadonlyArray<readonly [string, ContextEstimate, FirstCallUsage, string]> = [
      ['another model answered', estimateOf(120), { ...usageOf(130), model: 'anthropic/claude-sonnet-4-5' }, 'model-changed'],
      ['the prompt moved', estimateOf(120), { ...usageOf(130), through: 9 }, 'revision-changed'],
      ['the prefix moved', estimateOf(120), { ...usageOf(130), prefixHash: 'abcd' }, 'revision-changed'],
      ['compaction would rewrite it', { ...estimateOf(120), wouldCompact: true }, usageOf(130), 'would-compact'],
      ['the sections do not add up', { ...estimateOf(120), estimatedTokens: 121 }, usageOf(130), 'sections-disagree'],
      [
        'a section is reported twice',
        {
          ...estimateOf(120),
          sections: estimateOf(120).sections.map((part, index) => (index === 5 ? { section: 'system' as const, tokens: part.tokens } : part)),
        },
        usageOf(130),
        'sections-disagree',
      ],
    ]
    for (const [label, estimate, usage, reason] of cases) {
      const verdict = compare({ label, estimate, usage })
      assert.strictEqual(verdict._tag, 'mismatch', `${label} is not one request`)
      if (verdict._tag !== 'mismatch') continue
      assert.strictEqual(verdict.reason, reason, label)
    }
  })

  it('totals the sections and refuses to call a partly unmeasurable capture within the bound', () => {
    const capture: Capture = {
      note: 'two requests, one of them cancelled',
      samples: [
        { label: 'measured', estimate: estimateOf(100), usage: usageOf(110) },
        { label: 'cancelled', estimate: estimateOf(100), usage: null },
      ],
    }
    const report = compareCapture(capture)
    assert.strictEqual(report.measured, 1)
    assert.strictEqual(report.unknown, 1)
    assert.strictEqual(report.withinBound, 1)
    assert.strictEqual(report.outsideBound, 0)
    assert.strictEqual(report.worstErrorPercent, 9.09, '10 tokens short of the 110 the provider billed')
    assert.strictEqual(report.conclusion, 'incomplete', 'one missing actual is not a pass')
    const system = report.sections.find(entry => entry.section === 'system')
    assert.deepStrictEqual(system, { section: 'system', tokens: 20, samples: 2, sharePercent: 10 })
    const rendered = renderReport(report)
    assert.include(rendered, 'unknown: no-first-call')
    assert.include(rendered, 'incomplete: 1 measured (1 within ±15%, 0 outside), 1 unknown, 0 mismatched')
  })

  it('separates a capture that compared nothing from one that compared everything', () => {
    const nothing = compareCapture({ samples: [{ label: 'closed', estimate: estimateOf(90), usage: null }] })
    assert.strictEqual(nothing.conclusion, 'unmeasured')
    assert.isNull(nothing.worstErrorPercent)
    const outside = compareCapture({ samples: [{ label: 'wide', estimate: estimateOf(100), usage: usageOf(140) }] })
    assert.strictEqual(outside.conclusion, 'outside-bound')
    assert.strictEqual(outside.worstErrorPercent, 28.57, '40 of the 140 the provider billed')
    const inside = compareCapture({ samples: [{ label: 'close', estimate: estimateOf(100), usage: usageOf(100) }] })
    assert.strictEqual(inside.conclusion, 'within-bound')
    assert.strictEqual(inside.rows[0]?.verdict._tag, 'measured')
  })
})
