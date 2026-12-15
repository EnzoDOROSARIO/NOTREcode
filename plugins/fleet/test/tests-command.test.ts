import { assert, describe, it } from '@effect/vitest'
import {
  Caller,
  type CallerShape,
  CliFailure,
  CliSettings,
  Confirm,
  type ConfirmOptions,
  failure,
  Output,
  type OutputShape,
  Server,
  type ServerShape,
  type ServerTarget,
} from '@notrecode/cli-plugin'
import { type KernelShape } from '@notrecode/kernel/kernel-service'
import { type OperationDef, type UnaryKind } from '@notrecode/kernel/operation'
import { Effect, Schema, Stream } from 'effect'
import { TestsRunOutput } from '../src/contracts.ts'
import { testsRunCommand } from '../src/cli/tests.ts'
import { live, makeWorkspace, startCluster } from './cluster.ts'

/**
 * `notre tests run` is read by a person before a script sees it: one line per file, then the placement it chose. The
 * result object is the `--json` answer, never what a human run prints.
 */

/** One call the command made on the server, in the order it made them. */
interface ServerCall {
  readonly operation: string
  readonly input: unknown
  readonly target: ServerTarget | undefined
}

/** A failure's own `message`, for whatever a call failed with. */
const textOf = (error: unknown) =>
  typeof error === 'object' && error !== null && 'message' in error && typeof error.message === 'string' ? error.message : String(error)

/** The `Server` service the command reaches a coordinator through, forwarding to the cluster's real kernel. */
const recordingServer = (options: { readonly kernel: KernelShape; readonly calls: Array<ServerCall> }): ServerShape => ({
  invoke: <I, O, E>(operation: OperationDef<I, O, E, UnaryKind>, input: I, target?: ServerTarget) =>
    Effect.gen(function* () {
      options.calls.push({ operation: operation.id, input, target })
      return yield* options.kernel
        .invoke(operation, input)
        .pipe(Effect.mapError(error => failure(textOf(error), 'Read the failure above, then run `notre tests run --json`.')))
    }),
})

/** A `Caller` that refuses: `tests.run` is served by a coordinator, never by a local kernel. */
const neverLocal: CallerShape = {
  remote: false,
  invoke: () => Effect.fail(failure('notre tests run calls operations on the server, not through Caller', 'Run `notre fleet workers` to see the fleet.')),
  invokeTyped: () => Effect.fail(failure('notre tests run calls operations on the server, not through Caller', 'Run `notre fleet workers` to see the fleet.')),
  invokeEncoded: () =>
    Effect.fail(failure('notre tests run calls operations on the server, not through Caller', 'Run `notre fleet workers` to see the fleet.')),
  stream: () => Stream.fail(failure('notre tests run streams nothing', 'Run `notre fleet workers` to see the fleet.')),
  streamEncoded: () => Stream.fail(failure('notre tests run streams nothing', 'Run `notre fleet workers` to see the fleet.')),
}

/** What the command wrote: stdout and stderr kept apart, as a transcript marks the second with `! ` (artifacts/README). */
interface Recorded {
  readonly stdout: Array<string>
  readonly stderr: Array<string>
}

const recordingOutput = (recorded: Recorded): OutputShape => ({
  write: text => Effect.sync(() => void recorded.stdout.push(text)),
  line: text => Effect.sync(() => void recorded.stdout.push(text ?? '')),
  status: text => Effect.sync(() => void recorded.stderr.push(text ?? '')),
  diagnostic: text => Effect.sync(() => void recorded.stderr.push(text)),
})

/** `--json` as the CLI decides it from argv; without it a run is the human one. */
const jsonSettings = { json: true, quiet: false, verbose: false, color: false }
const humanSettings = { json: false, quiet: false, verbose: false, color: false }

/** Nobody is asked anything: `tests run` takes its placement from flags, and a red file fails instead of asking. */
const neverAsked: (options: ConfirmOptions) => Effect.Effect<boolean, CliFailure> = () =>
  Effect.fail(failure('notre tests run confirms nothing', 'Run it again with a different flag.'))

/** The refusal a command rendered, decoded from the `unknown` its `run` signature leaves. */
const rendered = Schema.decodeUnknownSync(CliFailure)
const testsRunOutput = Schema.decodeUnknownSync(Schema.fromJsonString(TestsRunOutput))

/** One line per file: `<ok|FAIL> <path> on <ranOn> <durationMs> ms`. */
const fileLine = /^(?:ok|FAIL) tests\/[a-z]+\.test\.mjs on \S+ \d+(?:\.\d+)? ms$/u

describe('notre tests run prints lines, not the result object', () => {
  // 15 s: a real worker over a loopback WebSocket, as the other cluster tests take.
  it.live(
    'a human run prints one line per file and a status line; --json prints the TestsRunOutput',
    () =>
      live(
        Effect.gen(function* () {
          const cluster = yield* startCluster({ workers: 1 })
          const workspace = yield* makeWorkspace([
            { name: 'alpha', ms: 1 },
            { name: 'beta', ms: 1, fails: true },
          ])
          const calls: Array<ServerCall> = []
          const run = (file: string, recorded: Recorded, settings: typeof jsonSettings = humanSettings) =>
            testsRunCommand
              .run({
                args: { files: [file] },
                flags: { workspace: workspace.root },
                prepared: undefined,
                usage: `notre tests run ${file}`,
              })
              .pipe(
                Effect.provideService(Caller, neverLocal),
                Effect.provideService(Output, recordingOutput(recorded)),
                Effect.provideService(Confirm, neverAsked),
                Effect.provideService(Server, recordingServer({ kernel: cluster.kernel, calls })),
                Effect.provideService(CliSettings, settings),
              )

          const human: Recorded = { stdout: [], stderr: [] }
          yield* run('tests/alpha.test.mjs', human)
          assert.deepStrictEqual(
            calls.map(call => call.operation),
            ['tests.run'],
            'the command asks the server, and only the server',
          )
          assert.isFalse(
            human.stdout.some(line => line.includes('{')),
            `a human run prints no JSON: ${human.stdout.join('\n')}`,
          )
          const lines = human.stdout.filter(line => line.trim() !== '')
          assert.lengthOf(lines, 1, `one line per file: ${human.stdout.join('\n')}`)
          assert.match(lines[0] ?? '', fileLine)
          assert.include(lines[0] ?? '', 'ok tests/alpha.test.mjs on ', 'a passing file leads with ok')
          assert.match(human.stderr.join('\n'), /\d+ file\(s\) on \S+; \d+ rescheduled, \d+ fell back here/u, 'the placement line follows the rows')

          const asked: Recorded = { stdout: [], stderr: [] }
          yield* run('tests/alpha.test.mjs', asked, jsonSettings)
          const decoded = testsRunOutput(asked.stdout.join('\n'))
          assert.lengthOf(decoded.results, 1, '--json carries the result object, unchanged')
          assert.strictEqual(decoded.results[0]?.path, 'tests/alpha.test.mjs')
          assert.strictEqual(decoded.results[0]?.exitCode, 0)

          // A red file still prints its FAIL row, then refuses with a command that shows the output it kept.
          const red: Recorded = { stdout: [], stderr: [] }
          const refusedExecution = rendered(yield* Effect.flip(run('tests/beta.test.mjs', red)))
          assert.include(refusedExecution.message, 'tests/beta.test.mjs')
          assert.include(red.stdout.join('\n'), 'FAIL tests/beta.test.mjs on ')
          assert.include(refusedExecution.hint, 'notre tests run tests/beta.test.mjs --json')
          assert.notInclude(refusedExecution.hint, 'printed above')
        }),
      ),
    15_000,
  )
})
