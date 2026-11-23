/**
 * Runs `workflowCommand`s read as JSON lines from stdin, concurrently, so tests can SIGKILL the process
 * at a crash point. Prints one JSON event per line on stdout, tagged with the command id.
 */
import * as NodeCrypto from '@effect/platform-node/NodeCrypto'
import * as NodeRuntime from '@effect/platform-node/NodeRuntime'
import * as NodeServices from '@effect/platform-node/NodeServices'
import { Effect, Layer, Runtime, Schema } from 'effect'
import { serveCommands, withDefault } from '../worker-events.ts'
import { workflowCommand } from './agent-run.ts'

const WorkflowCommand = Schema.Struct({
  id: Schema.String,
  db: Schema.String,
  command: withDefault(Schema.Literals(['run', 'signal', 'cancel', 'poll']), 'run'),
  runId: withDefault(Schema.String, 'run-1'),
  steps: Schema.Array(Schema.String),
  file: Schema.String,
  pauseBefore: Schema.OptionFromOptionalKey(Schema.String),
  pauseAfter: Schema.OptionFromOptionalKey(Schema.String),
})

/** The runner leaves timers behind, so the process exits explicitly once every command settled. */
serveCommands({
  schema: WorkflowCommand,
  handle: (command, emit) =>
    workflowCommand({
      db: command.db,
      command: command.command,
      runId: command.runId,
      steps: command.steps,
      file: command.file,
      crash: { pauseBefore: command.pauseBefore, pauseAfter: command.pauseAfter },
      emit,
    }),
}).pipe(
  Effect.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layerDigest)),
  NodeRuntime.runMain({ teardown: (exit, onExit) => Runtime.defaultTeardown(exit, code => (onExit(code), process.exit(code))) }),
)
