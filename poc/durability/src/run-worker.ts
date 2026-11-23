/**
 * One kernel per command, many commands per process. Reads one JSON command per stdin line, runs them
 * concurrently and prints one JSON event per line on stdout, tagged with the command id. Tests SIGKILL
 * it at a crash point and recover the journal in another process.
 */
import * as NodeCrypto from '@effect/platform-node/NodeCrypto'
import * as NodeRuntime from '@effect/platform-node/NodeRuntime'
import * as NodeServices from '@effect/platform-node/NodeServices'
import { SqliteClient } from '@effect/sql-sqlite-node'
import { Kernel, layer } from '@maocode/kernel'
import { Effect, Layer, Schema } from 'effect'
import { agentPlugin, approvalPolicyPlugin } from './agent-plugins.ts'
import { crashPoints } from './crash-points.ts'
import { durableRunsPlugin } from './durable-runs.ts'
import { runsResume, runsSignal, runsStart } from './operations.ts'
import { type Emit, serveCommands, withDefault } from './worker-events.ts'

const RunCommand = Schema.Struct({
  id: Schema.String,
  db: Schema.String,
  command: Schema.Literals(['start', 'resume', 'signal']),
  runId: withDefault(Schema.String, 'run-1'),
  prompt: withDefault(Schema.String, ''),
  file: withDefault(Schema.String, ''),
  pauseBefore: Schema.OptionFromOptionalKey(Schema.String),
  pauseAfter: Schema.OptionFromOptionalKey(Schema.String),
  agentVersion: withDefault(Schema.String, '1.0.0'),
  signalKind: withDefault(Schema.Literals(['approve', 'reject', 'cancel']), 'approve'),
  signalId: withDefault(Schema.String, 'signal-1'),
  acceptDrift: withDefault(Schema.Boolean, false),
})

const handle = (command: typeof RunCommand.Type, emit: Emit) =>
  Effect.gen(function* () {
    const kernel = yield* Kernel
    const runId = command.runId
    if (command.command === 'signal') {
      const kind = command.signalKind
      const result = yield* kernel.invoke(runsSignal, { runId, signalId: command.signalId, kind, by: 'alice', reason: `${kind} from test` })
      return yield* emit({ type: 'signal', recorded: result.recorded })
    }
    const outcome =
      command.command === 'start'
        ? yield* kernel.invoke(runsStart, { runId, prompt: command.prompt, path: command.file })
        : yield* kernel.invoke(runsResume, { runId, acceptDrift: command.acceptDrift })
    yield* emit({ type: 'outcome', ...outcome })
  }).pipe(
    Effect.catch(error => emit({ type: 'error', tag: error._tag, error })),
    Effect.provide(
      Layer.unwrap(
        Effect.map(Effect.all([agentPlugin({ version: command.agentVersion }), durableRunsPlugin()]), ([agent, durable]) =>
          layer([agent, approvalPolicyPlugin, durable, crashPoints({ pauseBefore: command.pauseBefore, pauseAfter: command.pauseAfter, emit })]),
        ),
      ),
    ),
    Effect.provide(SqliteClient.layer({ filename: command.db })),
  )

serveCommands({ schema: RunCommand, handle }).pipe(Effect.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layerDigest)), NodeRuntime.runMain)
