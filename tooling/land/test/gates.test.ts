import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { Effect, FileSystem, Path, Schema } from 'effect'
import { Gates, testReportSchema } from '../gates.ts'

/**
 * Gate parsing reads vitest's own JSON report. The two fixtures are real captured reports: `report-passing.json` from
 * `tooling/obvious/test/hints.test.ts` and `report-failing.json` from a throwaway file whose second test threw (one
 * failure with its message). Parsing is proven here; the reporter invocation itself is proven by the live test below.
 */
const fixtures = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const read = (name: string) =>
    Effect.flatMap(fs.readFileString(path.join(import.meta.dirname, 'fixtures', name)), text =>
      Schema.decodeUnknownEffect(Schema.fromJsonString(testReportSchema))(text),
    )
  return { passing: yield* read('report-passing.json'), failing: yield* read('report-failing.json') }
})

describe('gates', () => {
  it.effect('reads a passing report as no failing file', () =>
    Effect.gen(function* () {
      const reports = yield* fixtures
      assert.deepStrictEqual(Gates.failingFilesOf(reports.passing), [])
      assert.strictEqual(reports.passing.success, true)
      assert.match(Gates.describeReport(reports.passing), /^\d+\/\d+ tests passed$/u)
    }).pipe(Effect.provide(NodeServices.layer)),
  )

  it.effect('reads a failing report as its failing file, never as success', () =>
    Effect.gen(function* () {
      const reports = yield* fixtures
      const failed = Gates.failingFilesOf(reports.failing)
      assert.strictEqual(failed.length, 1)
      assert.match(failed[0] ?? '', /failing\.test\.ts$/u)
      assert.strictEqual(reports.failing.success, false)
      assert.isAbove(reports.failing.numFailedTests, 0)
    }).pipe(Effect.provide(NodeServices.layer)),
  )

  it.effect('calls a file that passes alone FLAKY_UNDER_LOAD and keeps one that still fails red', () =>
    Effect.gen(function* () {
      const classified = yield* Gates.classifyReruns({
        failedFiles: ['a.test.ts', 'b.test.ts'],
        rerun: file => Effect.succeed(file === 'a.test.ts' ? [] : ['b.test.ts: suite fails\nAssertionError: still red']),
      })
      assert.deepStrictEqual(classified.flaky, ['a.test.ts'])
      assert.deepStrictEqual(classified.stillFailing, ['b.test.ts: suite fails\nAssertionError: still red'])
    }),
  )

  it.live(
    'runs vitest for real and parses its report',
    () =>
      Effect.gen(function* () {
        const path = yield* Path.Path
        const cwd = path.resolve(import.meta.dirname, '../../..')
        const run = yield* Gates.runVitest({
          cwd,
          label: 'fixture file',
          args: ['run', 'tooling/obvious/test/hints.test.ts', '--project', 'unit', '--project', 'system'],
          timeout: '120 seconds',
        })
        assert.deepStrictEqual(run.failedFiles, [])
        assert.isAbove(run.report.numTotalTests, 0)
        assert.strictEqual(run.report.success, true)
      }).pipe(Effect.provide(NodeServices.layer)),
    120_000,
  )
})
