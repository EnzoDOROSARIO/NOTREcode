import { assert, describe, it } from '@effect/vitest'
import { LoadSensitive } from '../load-sensitive.ts'

/**
 * VISION 16.42: the failure lines `load-reporter.ts` writes beside each red case are only evidence once something reads
 * them across runs. These cases feed whole stderr logs (Vitest's own output around the JSON lines) and check the verdict
 * per test: a case that failed only while the machine was oversubscribed, more than once, is load-sensitive; one failure
 * on an idle machine makes it a real failure; a single loaded failure is only a suspect; a machine with no `/proc`
 * gives no verdict at all.
 */

const failure = (input: { readonly test: string; readonly normalized: number | null; readonly kind?: 'timeout' | 'other'; readonly at?: number }) =>
  JSON.stringify({
    event: 'failed-case',
    project: 'unit',
    file: 'plugins/x/test/x.test.ts',
    test: input.test,
    kind: input.kind ?? 'timeout',
    at: input.at ?? 1,
    load: {
      outcome: input.normalized === null ? 'unavailable' : 'sampled',
      load1m: input.normalized === null ? null : input.normalized * 4,
      quota: null,
      allowedCpus: 4,
      cpus: input.normalized === null ? null : 4,
      normalized: input.normalized,
    },
  })

const runOne = [
  ' RUN  v4.0.0 /repo',
  failure({ test: 'boots under load', normalized: 2.5 }),
  failure({ test: 'asserts a sum', normalized: 0.2, kind: 'other' }),
  failure({ test: 'reads on a mac', normalized: null }),
  ' Test Files  1 failed (1)',
].join('\n')

const runTwo = [
  failure({ test: 'boots under load', normalized: 1.6, at: 2 }),
  failure({ test: 'asserts a sum', normalized: 3.1, kind: 'other', at: 2 }),
  failure({ test: 'flips once', normalized: 1.9, at: 2 }),
  '{"event":"failures-dropped","count":3,"at":2}',
  '{"not":"evidence"}',
].join('\n')

describe('load-sensitive tests from failure evidence', () => {
  it('classifies each failing case across runs: load-sensitive, fails idle, suspect, unknown', () => {
    const report = LoadSensitive.report({ logs: [runOne, runTwo], threshold: 1 })
    assert.deepStrictEqual(
      report.tests.map(row => `${row.verdict} ${row.test} ×${row.failures} ${row.timeouts}t ${row.minLoad ?? '?'}-${row.maxLoad ?? '?'}`),
      [
        'load-sensitive boots under load ×2 2t 1.6-2.5',
        'suspect flips once ×1 1t 1.9-1.9',
        'fails-idle asserts a sum ×2 0t 0.2-3.1',
        'unknown reads on a mac ×1 1t ?-?',
      ],
    )
    assert.strictEqual(report.dropped, 3, 'failures past the reporter cap are counted, not invented')
    assert.strictEqual(report.lines, 7, 'only decodable evidence lines count')
  })

  it('a higher threshold turns a loaded pair into fails-idle evidence, never the other way round', () => {
    const report = LoadSensitive.report({ logs: [runOne, runTwo], threshold: 2 })
    assert.strictEqual(report.tests.find(row => row.test === 'boots under load')?.verdict, 'fails-idle')
  })

  it('prints one line per test with the next step for a load-sensitive one', () => {
    const text = LoadSensitive.describe(LoadSensitive.report({ logs: [runOne, runTwo], threshold: 1 }))
    assert.include(text, 'load-sensitive  plugins/x/test/x.test.ts > boots under load  2 failures (2 timeouts), load 1.6–2.5')
    assert.include(text, 'quarantine')
    assert.include(text, '3 failures past the reporter cap were not recorded')
  })

  it('says so when the logs carry no evidence line', () => {
    assert.include(LoadSensitive.describe(LoadSensitive.report({ logs: [' Test Files  3 passed (3)'], threshold: 1 })), 'No failure evidence')
  })
})
