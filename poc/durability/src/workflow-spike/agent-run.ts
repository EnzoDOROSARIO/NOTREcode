/**
 * Spike: the same agent run on `effect/workflow`, backed by `ClusterWorkflowEngine` + `SingleRunner` on
 * `@effect/sql-sqlite-node`. Each `workflowCommand` builds a fresh engine on the sqlite file, the same as a
 * process restart; `workflow-worker.ts` runs one command per process so tests can SIGKILL it.
 */
import { SqliteClient } from '@effect/sql-sqlite-node'
import { Cause, Deferred, Effect, Exit, FileSystem, Layer, Option, Schedule, Schema } from 'effect'
import { ClusterWorkflowEngine, SingleRunner } from 'effect/cluster'
import { Activity, DurableDeferred, Workflow, WorkflowEngine } from 'effect/workflow'
import { type Emit, hang } from '../worker-events.ts'

export interface CrashPoints {
  readonly pauseBefore: Option.Option<string>
  readonly pauseAfter: Option.Option<string>
}

export interface WorkflowCommand {
  readonly db: string
  readonly command: 'run' | 'signal' | 'cancel' | 'poll'
  readonly runId: string
  readonly steps: ReadonlyArray<string>
  readonly file: string
  readonly crash: CrashPoints
  readonly emit: Emit
}

const AgentRun = Workflow.make('AgentRun', {
  payload: { runId: Schema.String, path: Schema.String, steps: Schema.Array(Schema.String) },
  success: Schema.String,
  idempotencyKey: payload => payload.runId,
})

const approval = DurableDeferred.make('approval', { success: Schema.String })

const appendLine = (options: { readonly path: string; readonly step: string; readonly crash: CrashPoints; readonly emit: Emit }) =>
  Activity.make({
    name: `tool:${options.step}`,
    success: Schema.String,
    execute: Effect.gen(function* () {
      const key = `tool:${options.step}`
      const fs = yield* FileSystem.FileSystem
      if (Option.contains(options.crash.pauseBefore, key)) {
        yield* options.emit({ type: 'paused', key })
        return yield* hang
      }
      yield* Effect.orDie(fs.writeFileString(options.path, `${options.step}\n`, { flag: 'a' }))
      yield* options.emit({ type: 'tool-executed', key })
      if (Option.contains(options.crash.pauseAfter, key)) {
        yield* options.emit({ type: 'paused', key })
        return yield* hang
      }
      return options.step
    }),
  })

/** `suspended` completes when the approval wait parks the run (not when an interrupt or shutdown stops it). */
const workflowLayer = (options: { readonly crash: CrashPoints; readonly emit: Emit; readonly suspended: Deferred.Deferred<void> }) =>
  AgentRun.toLayer(payload =>
    Effect.gen(function* () {
      const instance = yield* WorkflowEngine.WorkflowInstance
      for (const step of payload.steps) {
        if (step.includes('deploy')) {
          yield* options.emit({ type: 'waiting-approval', key: `tool:${step}` })
          const by = yield* DurableDeferred.await(approval).pipe(
            Effect.onInterrupt(() => (instance.suspended && !instance.interrupted ? Deferred.succeed(options.suspended, undefined) : Effect.void)),
          )
          yield* options.emit({ type: 'approved', by })
        }
        yield* appendLine({ path: payload.path, step, crash: options.crash, emit: options.emit })
      }
      return `done: ${payload.steps.join(', ')}`
    }),
  )

const pollResult = Option.match({
  onNone: () => 'none',
  onSome: (value: Workflow.Result<string, never>) => (value._tag === 'Complete' ? `Complete:${value.exit._tag}` : value._tag),
})

export const workflowCommand = (options: WorkflowCommand) =>
  Effect.gen(function* () {
    const payload = { runId: options.runId, path: options.file, steps: options.steps }
    const suspended = yield* Deferred.make<void>()
    const engine = workflowLayer({ crash: options.crash, emit: options.emit, suspended }).pipe(
      Layer.provideMerge(ClusterWorkflowEngine.layer),
      Layer.provideMerge(SingleRunner.layer({ runnerStorage: 'memory' })),
      Layer.provide(SqliteClient.layer({ filename: options.db })),
    )
    const poll = Effect.flatMap(AgentRun.executionId(payload), executionId => AgentRun.poll(executionId))
    const command = Effect.gen(function* () {
      if (options.command === 'signal') {
        const token = yield* DurableDeferred.tokenFromPayload(approval, { workflow: AgentRun, payload })
        yield* DurableDeferred.succeed(approval, { token, value: 'alice' })
        return yield* options.emit({ type: 'signal' })
      }
      if (options.command === 'cancel') {
        yield* AgentRun.interrupt(yield* AgentRun.executionId(payload))
        return yield* options.emit({ type: 'cancelled' })
      }
      if (options.command === 'poll') return yield* options.emit({ type: 'poll', result: pollResult(yield* poll) })

      const executionId = yield* AgentRun.execute(payload, { discard: true })
      yield* options.emit({ type: 'started', executionId })
      // `execute` waits past `Suspended` replies, so a parked run is observed through the stored reply instead.
      const parked = Deferred.await(suspended).pipe(
        Effect.andThen(Effect.repeat(poll, { until: result => pollResult(result) === 'Suspended', schedule: Schedule.spaced('5 millis') })),
        Effect.as(Option.none<string>()),
      )
      const output = yield* Effect.raceFirst(Effect.map(AgentRun.execute(payload), Option.some), parked).pipe(Effect.exit)
      if (Exit.isFailure(output)) return yield* options.emit({ type: 'outcome', interrupted: Cause.hasInterruptsOnly(output.cause) })
      yield* options.emit({ type: 'outcome', output: Option.getOrNull(output.value) })
    })
    return yield* Effect.provide(command, engine)
  }).pipe(Effect.scoped, Effect.withSpan('workflow command', { attributes: { command: options.command } }))
