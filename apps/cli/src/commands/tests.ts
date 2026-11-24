import { testsRun } from '@maocode/fleet/contracts'
import { Effect } from 'effect'
import { cliErrors } from '../errors.ts'
import { Output } from '../output.ts'
import { formats } from '../format.ts'
import { invokeServer, serverTarget } from '../remote.ts'
import { withCoreRuntime } from '../runtime.ts'
import { fleet } from './fleet.ts'

export interface TestsRunOptions {
  /** Test files, relative to the workspace root (or `--workspace`). */
  readonly files: ReadonlyArray<string>
  /** Snapshot root. Default: the server's project directory. */
  readonly workspace: string | undefined
  /** Force worker placement; without it `tests.plan` decides (`auto`), and a tiny job stays local. */
  readonly remote: boolean
  /** Concurrent test processes on the server when work falls back locally. */
  readonly slots: number
  readonly url: string | undefined
}

/**
 * Runs each test file through the coordinator's `tests.run`: planned, snapshotted to workers it lacks, rescheduled when a
 * worker is lost, leftovers run on the server. The placement decision and every result are printed as JSON.
 */
export const run = (options: TestsRunOptions) =>
  withCoreRuntime(
    ({ runtime }) =>
      Effect.gen(function* () {
        yield* fleet.require(runtime)
        const out = yield* Output
        const result = yield* invokeServer(yield* serverTarget({ url: options.url }), testsRun, {
          files: options.files.map(path => ({ path, historicalMs: 0 })),
          localSlots: options.slots,
          placement: options.remote ? 'remote' : 'auto',
          ...(options.workspace === undefined ? {} : { workspace: options.workspace }),
        })
        const ranOn = [...new Set(result.results.map(entry => entry.ranOn))].join(', ')
        yield* out.status(
          `${result.placement.chosen} (${result.placement.reason}): ${result.results.length} file(s) on ${ranOn || 'nothing'}; ${
            result.rescheduledShards
          } rescheduled, ${result.ranLocallyAfterLoss} fell back here`,
        )
        yield* out.line(yield* formats.compactJson(result))
        const failed = result.results.filter(entry => entry.exitCode !== 0)
        // The results are already on stdout; failing here makes `main` exit 1 like any other failed command.
        if (failed.length > 0)
          return yield* cliErrors.failure(
            `${failed.length} test file(s) failed: ${failed.map(entry => entry.path).join(', ')}`,
            'Their stdout and stderr are in the JSON printed above; fix them and run `mao tests run` again.',
          )
      }),
    { pluginLoad: 'off' },
  )
