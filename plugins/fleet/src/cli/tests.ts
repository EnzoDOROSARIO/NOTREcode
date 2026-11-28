import { defineCliCommand, failure, Output, Server, type ServerTarget } from '@maocode/cli-plugin'
import { Effect, Schema } from 'effect'
import { testsRun } from '../contracts.ts'
import { onFleet } from './fleet.ts'

/** `mao serve` address when it is not `server.host:server.port` (after `mao serve --port 0`). */
const urlFlag = Schema.optionalKey(
  Schema.String.annotate({
    description: '`mao serve` address when it is not server.host:server.port (for example after `mao serve --port 0`).',
  }),
)

const targetOf = (flags: { readonly url?: string | undefined }): ServerTarget => (flags.url === undefined ? {} : { url: flags.url })

interface RunOptions {
  /** Test files, relative to the workspace root (or `--workspace`). */
  readonly files: ReadonlyArray<string>
  /** Snapshot root. Default: the server's project directory. */
  readonly workspace: string | undefined
  /** Force worker placement; without it `tests.plan` decides (`auto`), and a tiny job stays local. */
  readonly remote: boolean
  /** Concurrent test processes on the server when work falls back locally. */
  readonly slots: number
  readonly target: ServerTarget
}

/**
 * Runs each test file through the coordinator's `tests.run`: planned, snapshotted to workers it lacks, rescheduled when a
 * worker is lost, leftovers run on the server. The placement decision and every result are printed as JSON.
 */
const runTests = (options: RunOptions) =>
  Effect.gen(function* () {
    const server = yield* Server
    const out = yield* Output
    const asked = {
      files: options.files.map(path => ({ path, historicalMs: 0 })),
      localSlots: options.slots,
      placement: options.remote ? ('remote' as const) : ('auto' as const),
    }
    const input = options.workspace === undefined ? asked : { ...asked, workspace: options.workspace }
    const result = yield* onFleet(server.invoke(testsRun, input, options.target))
    const ranOn = [...new Set(result.results.map(entry => entry.ranOn))].join(', ')
    yield* out.status(
      `${result.placement.chosen} (${result.placement.reason}): ${result.results.length} file(s) on ${ranOn || 'nothing'}; ${
        result.rescheduledShards
      } rescheduled, ${result.ranLocallyAfterLoss} fell back here`,
    )
    yield* out.line(yield* Effect.sync(() => JSON.stringify(result)))
    const failed = result.results.filter(entry => entry.exitCode !== 0)
    // The results are already on stdout; failing here makes `main` exit 1 like any other failed command.
    if (failed.length > 0)
      return yield* failure(
        `${failed.length} test file(s) failed: ${failed.map(entry => entry.path).join(', ')}`,
        'Their stdout and stderr are in the JSON printed above; fix them and run `mao tests run` again.',
      )
  })

export const testsRunCommand = defineCliCommand({
  args: Schema.Struct({
    files: Schema.optionalKey(Schema.Array(Schema.String).annotate({ description: 'Test files, relative to --workspace (or the server project).' })),
  }),
  flags: Schema.Struct({
    workspace: Schema.optionalKey(Schema.String.annotate({ description: 'Snapshot root passed to tests.plan/tests.run.' })),
    remote: Schema.optionalKey(Schema.Boolean.annotate({ description: 'Require worker placement instead of letting tests.plan decide.' })),
    slots: Schema.optionalKey(Schema.Int.annotate({ description: 'Concurrent test processes when work falls back to the server.' })),
    url: urlFlag,
  }),
  run: ({ args, flags }) =>
    runTests({
      files: args.files ?? [],
      workspace: flags.workspace,
      remote: flags.remote === true,
      slots: flags.slots ?? 1,
      target: targetOf(flags),
    }),
})
