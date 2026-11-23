/**
 * Spike: the same agent run on `effect/workflow`, backed by `ClusterWorkflowEngine` + `SingleRunner` on
 * `@effect/sql-sqlite-node`. One process per invocation; tests kill it with SIGKILL and start it again.
 */
import { NodeCrypto, NodeRuntime, NodeServices } from '@effect/platform-node'
import { SqliteClient } from '@effect/sql-sqlite-node'
import { Cause, Console, Effect, Exit, FileSystem, Layer, Option, Runtime, Schema } from 'effect'
import { Command, Flag } from 'effect/cli'
import { ClusterWorkflowEngine, SingleRunner } from 'effect/cluster'
import { Activity, DurableDeferred, Workflow } from 'effect/workflow'

const flags = {
  db: Flag.String('db').pipe(Flag.withDefault('workflow.sqlite')),
  command: Flag.Literals('command', ['run', 'signal', 'cancel', 'poll']).pipe(Flag.withDefault('run')),
  runId: Flag.String('run-id').pipe(Flag.withDefault('run-1')),
  steps: Flag.String('steps').pipe(Flag.withDefault('')),
  file: Flag.String('file').pipe(Flag.withDefault('')),
  pauseBefore: Flag.String('pause-before').pipe(Flag.optional),
  pauseAfter: Flag.String('pause-after').pipe(Flag.optional),
}

interface CrashPoints {
  readonly pauseBefore: Option.Option<string>
  readonly pauseAfter: Option.Option<string>
}

const emit = (event: Record<string, unknown>) => Console.log(JSON.stringify(event))
const hang = Effect.andThen(Effect.sleep('1 hour'), Effect.die('crash point was not killed'))

const AgentRun = Workflow.make('AgentRun', {
  payload: { runId: Schema.String, path: Schema.String, steps: Schema.Array(Schema.String) },
  success: Schema.String,
  idempotencyKey: payload => payload.runId,
})

const approval = DurableDeferred.make('approval', { success: Schema.String })

const appendLine = (options: { readonly path: string; readonly step: string; readonly crash: CrashPoints }) =>
  Activity.make({
    name: `tool:${options.step}`,
    success: Schema.String,
    execute: Effect.gen(function* () {
      const step = options.step
      const fs = yield* FileSystem.FileSystem
      if (Option.contains(options.crash.pauseBefore, `tool:${step}`)) {
        yield* emit({ type: 'paused', key: `tool:${step}` })
        return yield* hang
      }
      yield* Effect.orDie(fs.writeFileString(options.path, `${step}\n`, { flag: 'a' }))
      yield* emit({ type: 'tool-executed', key: `tool:${step}` })
      if (Option.contains(options.crash.pauseAfter, `tool:${step}`)) {
        yield* emit({ type: 'paused', key: `tool:${step}` })
        return yield* hang
      }
      return step
    }),
  })

const workflowLayer = (crash: CrashPoints) =>
  AgentRun.toLayer(payload =>
    Effect.gen(function* () {
      for (const step of payload.steps) {
        if (step.includes('deploy')) {
          yield* emit({ type: 'waiting-approval', key: `tool:${step}` })
          const by = yield* DurableDeferred.await(approval)
          yield* emit({ type: 'approved', by })
        }
        yield* appendLine({ path: payload.path, step, crash })
      }
      return `done: ${payload.steps.join(', ')}`
    }),
  )

const worker = Command.make('workflow-worker', flags, values => {
  const payload = {
    runId: values.runId,
    path: values.file,
    steps: values.steps
      .split(',')
      .map(step => step.trim())
      .filter(step => step.length > 0),
  }
  const engine = workflowLayer(values).pipe(
    Layer.provideMerge(ClusterWorkflowEngine.layer),
    Layer.provideMerge(SingleRunner.layer({ runnerStorage: 'memory' })),
    Layer.provide(SqliteClient.layer({ filename: values.db })),
  )
  return Effect.gen(function* () {
    if (values.command === 'signal') {
      const token = yield* DurableDeferred.tokenFromPayload(approval, { workflow: AgentRun, payload })
      yield* DurableDeferred.succeed(approval, { token, value: 'alice' })
      return yield* emit({ type: 'signal' })
    }
    if (values.command === 'cancel') {
      yield* AgentRun.interrupt(yield* AgentRun.executionId(payload))
      return yield* emit({ type: 'cancelled' })
    }
    if (values.command === 'poll') {
      const executionId = yield* AgentRun.executionId(payload)
      const result = yield* AgentRun.poll(executionId)
      return yield* emit({
        type: 'poll',
        result: Option.match(result, { onNone: () => 'none', onSome: value => (value._tag === 'Complete' ? `Complete:${value.exit._tag}` : value._tag) }),
      })
    }
    const executionId = yield* AgentRun.execute(payload, { discard: true })
    yield* emit({ type: 'started', executionId })
    const output = yield* AgentRun.execute(payload).pipe(Effect.timeoutOption('3 seconds'), Effect.exit)
    if (Exit.isFailure(output)) return yield* emit({ type: 'outcome', interrupted: Cause.hasInterruptsOnly(output.cause) })
    yield* emit({ type: 'outcome', output: Option.getOrNull(output.value) })
  }).pipe(Effect.provide(engine), Effect.scoped)
})

/** The runner leaves timers behind, so the process exits explicitly once the command settles. */
Command.run(worker, { version: '0.0.0' }).pipe(
  Effect.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layerDigest)),
  NodeRuntime.runMain({ teardown: (exit, onExit) => Runtime.defaultTeardown(exit, code => (onExit(code), process.exit(code))) }),
)
