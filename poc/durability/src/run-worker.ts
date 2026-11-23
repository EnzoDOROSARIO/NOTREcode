/**
 * One process = one kernel. Tests spawn this file, kill it with SIGKILL, and spawn it again on the
 * same journal to prove recovery. Prints one JSON object per line on stdout.
 */
import { NodeCrypto, NodeRuntime, NodeServices } from '@effect/platform-node'
import { SqliteClient } from '@effect/sql-sqlite-node'
import { contribute, definePlugin, Kernel, layer } from '@maocode/kernel'
import { Console, Effect, Layer, Option } from 'effect'
import { Command, Flag } from 'effect/cli'
import { agentPlugin, approvalPolicyPlugin } from './agent-plugins.ts'
import { durableRunsPlugin } from './durable-runs.ts'
import { runsResume, runsSignal, runsStart, toolsExecute } from './operations.ts'

const flags = {
  db: Flag.String('db').pipe(Flag.withDefault('runs.sqlite')),
  command: Flag.Literals('command', ['start', 'resume', 'signal']),
  runId: Flag.String('run-id').pipe(Flag.withDefault('run-1')),
  prompt: Flag.String('prompt').pipe(Flag.withDefault('')),
  file: Flag.String('file').pipe(Flag.withDefault('')),
  pauseBefore: Flag.String('pause-before').pipe(Flag.optional),
  pauseAfter: Flag.String('pause-after').pipe(Flag.optional),
  agentVersion: Flag.String('agent-version').pipe(Flag.withDefault('1.0.0')),
  signalKind: Flag.Literals('signal-kind', ['approve', 'reject', 'cancel']).pipe(Flag.withDefault('approve')),
  signalId: Flag.String('signal-id').pipe(Flag.withDefault('signal-1')),
  acceptDrift: Flag.Boolean('accept-drift').pipe(Flag.withDefault(false)),
}

const emit = (event: Record<string, unknown>) => Console.log(JSON.stringify(event))

/** `Effect.never` holds no timer, so Node would exit on its own before the test's SIGKILL lands. */
const hang = Effect.andThen(Effect.sleep('1 hour'), Effect.die('crash point was not killed'))

/** Test-only seam, added as a plugin: the run under test is unchanged. */
const crashPoints = (options: { readonly pauseBefore: Option.Option<string>; readonly pauseAfter: Option.Option<string> }) =>
  definePlugin({
    id: 'crash-points',
    version: '1.0.0',
    setup: Effect.succeed([
      contribute(toolsExecute).around({
        name: 'pause',
        band: 'outermost',
        wrap: next => input =>
          Effect.gen(function* () {
            const key = input.idempotencyKey.split('/').at(-1)
            if (key !== undefined && Option.contains(options.pauseBefore, key)) {
              yield* emit({ type: 'paused', at: 'before', key })
              return yield* hang
            }
            const result = yield* next(input)
            yield* emit({ type: 'tool-executed', key, outcome: result.outcome })
            if (key !== undefined && Option.contains(options.pauseAfter, key)) {
              yield* emit({ type: 'paused', at: 'after-side-effect', key })
              return yield* hang
            }
            return result
          }),
      }),
    ]),
  })

const worker = Command.make('run-worker', flags, values =>
  Effect.gen(function* () {
    const kernel = yield* Kernel
    const runId = values.runId
    if (values.command === 'signal') {
      const kind = values.signalKind
      const result = yield* kernel.invoke(runsSignal, { runId, signalId: values.signalId, kind, by: 'alice', reason: `${kind} from test` })
      return yield* emit({ type: 'signal', ...result })
    }
    const outcome =
      values.command === 'start'
        ? yield* kernel.invoke(runsStart, { runId, prompt: values.prompt, path: values.file })
        : yield* kernel.invoke(runsResume, { runId, acceptDrift: values.acceptDrift })
    yield* emit({ type: 'outcome', ...outcome })
  }).pipe(
    Effect.catch(error => emit({ type: 'error', tag: error._tag, error })),
    Effect.provide(
      Layer.unwrap(
        Effect.map(Effect.all([agentPlugin({ version: values.agentVersion }), durableRunsPlugin()]), ([agent, durable]) =>
          layer([agent, approvalPolicyPlugin, durable, crashPoints(values)]),
        ),
      ),
    ),
    Effect.provide(SqliteClient.layer({ filename: values.db })),
  ),
)

Command.run(worker, { version: '0.0.0' }).pipe(Effect.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layerDigest)), NodeRuntime.runMain)
