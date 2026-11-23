/**
 * Spike: the same agent run on `effect/workflow`, backed by `ClusterWorkflowEngine` + `SingleRunner` on
 * node:sqlite. One process per invocation; tests kill it with SIGKILL and start it again.
 */
import { appendFileSync } from 'node:fs'
import { parseArgs } from 'node:util'
import { Cause, Effect, Exit, Layer, Option, Schema } from 'effect'
import { ClusterWorkflowEngine, SingleRunner } from 'effect/cluster'
import { Digest } from 'effect/crypto'
import { Activity, DurableDeferred, Workflow } from 'effect/workflow'
import { sqliteLayer } from './sqlite-client.ts'

const { values } = parseArgs({
  options: {
    db: { type: 'string', default: 'workflow.sqlite' },
    command: { type: 'string', default: 'run' },
    'run-id': { type: 'string', default: 'run-1' },
    steps: { type: 'string', default: '' },
    file: { type: 'string', default: '' },
    'pause-before': { type: 'string' },
    'pause-after': { type: 'string' },
  },
})

const emit = (event: Record<string, unknown>) => Effect.sync(() => process.stdout.write(`${JSON.stringify(event)}\n`))
const hang = Effect.andThen(Effect.sleep('1 hour'), Effect.die('crash point was not killed'))

const AgentRun = Workflow.make('AgentRun', {
  payload: { runId: Schema.String, path: Schema.String, steps: Schema.Array(Schema.String) },
  success: Schema.String,
  idempotencyKey: payload => payload.runId,
})

const approval = DurableDeferred.make('approval', { success: Schema.String })

const appendLine = (path: string, step: string) =>
  Activity.make({
    name: `tool:${step}`,
    success: Schema.String,
    execute: Effect.gen(function* () {
      if (`tool:${step}` === values['pause-before']) {
        yield* emit({ type: 'paused', key: `tool:${step}` })
        return yield* hang
      }
      appendFileSync(path, `${step}\n`)
      yield* emit({ type: 'tool-executed', key: `tool:${step}` })
      if (`tool:${step}` === values['pause-after']) {
        yield* emit({ type: 'paused', key: `tool:${step}` })
        return yield* hang
      }
      return step
    }),
  })

const workflowLayer = AgentRun.toLayer(payload =>
  Effect.gen(function* () {
    for (const step of payload.steps) {
      if (step.includes('deploy')) {
        yield* emit({ type: 'waiting-approval', key: `tool:${step}` })
        const by = yield* DurableDeferred.await(approval)
        yield* emit({ type: 'approved', by })
      }
      yield* appendLine(payload.path, step)
    }
    return `done: ${payload.steps.join(', ')}`
  }),
)

const engine = workflowLayer.pipe(
  Layer.provideMerge(ClusterWorkflowEngine.layer),
  Layer.provideMerge(SingleRunner.layer({ runnerStorage: 'memory' })),
  Layer.provide(sqliteLayer(values.db)),
  Layer.provide(Digest.layerWebCrypto),
)

const payload = {
  runId: values['run-id'],
  path: values.file,
  steps: values.steps
    .split(',')
    .map(step => step.trim())
    .filter(step => step.length > 0),
}

const main = Effect.gen(function* () {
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
}).pipe(Effect.provide(engine))

await Effect.runPromise(Effect.scoped(main))
process.exit(0)
