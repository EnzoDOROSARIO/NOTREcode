import { NodeServices } from '@effect/platform-node'
import { assert, describe, it } from '@effect/vitest'
import { Effect, Path } from 'effect'
import { fileLines, runWorker, scratchDir, type WorkerEvent, workflowWorker } from './worker-process.ts'

const workflow = (args: ReadonlyArray<string>, killOn?: (event: WorkerEvent) => boolean) => runWorker(args, killOn, workflowWorker)
const executed = (events: ReadonlyArray<WorkerEvent>) => events.filter(event => event.type === 'tool-executed').map(event => event.key)
const outcomeOf = (events: ReadonlyArray<WorkerEvent>) => events.find(event => event.type === 'outcome')

const setup = (steps: string) =>
  Effect.gen(function* () {
    const dir = yield* scratchDir
    const path = yield* Path.Path
    const file = path.join(dir, 'out.txt')
    return { file, args: ['--db', path.join(dir, 'workflow.sqlite'), '--steps', steps, '--file', file] }
  })

describe('spike: effect/workflow on ClusterWorkflowEngine + SingleRunner + @effect/sql-sqlite-node', () => {
  it.live('kill -9 after activity A committed, before B: restart skips A and completes', () =>
    Effect.gen(function* () {
      const run = yield* setup('A, B')
      const crashed = yield* workflow([...run.args, '--pause-before', 'tool:B'], event => event.type === 'paused')
      assert.strictEqual(crashed.signal, 'SIGKILL')
      const resumed = yield* workflow(run.args)
      assert.deepStrictEqual(executed(resumed.events), ['tool:B'])
      assert.strictEqual(outcomeOf(resumed.events)?.output, 'done: A, B')
      assert.deepStrictEqual(yield* fileLines(run.file), ['A', 'B'])
    }).pipe(Effect.provide(NodeServices.layer)),
  )

  it.live('kill -9 between a side effect and the activity commit duplicates it: activities must be idempotent', () =>
    Effect.gen(function* () {
      const run = yield* setup('A, B')
      yield* workflow([...run.args, '--pause-after', 'tool:A'], event => event.type === 'paused')
      const resumed = yield* workflow(run.args)
      assert.deepStrictEqual(executed(resumed.events), ['tool:A', 'tool:B'])
      assert.deepStrictEqual(yield* fileLines(run.file), ['A', 'A', 'B'])
    }).pipe(Effect.provide(NodeServices.layer)),
  )

  it.live('a DurableDeferred approval completed by another process resumes the run', () =>
    Effect.gen(function* () {
      const run = yield* setup('build, deploy')
      const started = yield* workflow(run.args)
      assert.strictEqual(outcomeOf(started.events)?.output, null)
      assert.strictEqual((yield* workflow([...run.args, '--command', 'poll'])).events[0]?.result, 'Suspended')
      yield* workflow([...run.args, '--command', 'signal'])
      const resumed = yield* workflow(run.args)
      assert.strictEqual(outcomeOf(resumed.events)?.output, 'done: build, deploy')
      assert.deepStrictEqual(yield* fileLines(run.file), ['build', 'deploy'])
    }).pipe(Effect.provide(NodeServices.layer)),
  )

  it.live('interrupt is recorded durably and applied when the run next replays', () =>
    Effect.gen(function* () {
      const run = yield* setup('build, deploy, after')
      yield* workflow(run.args)
      yield* workflow([...run.args, '--command', 'cancel'])
      const replayed = yield* workflow(run.args)
      assert.strictEqual(outcomeOf(replayed.events)?.interrupted, true)
      assert.strictEqual((yield* workflow([...run.args, '--command', 'poll'])).events[0]?.result, 'Complete:Failure')
      assert.deepStrictEqual(yield* fileLines(run.file), ['build'])
    }).pipe(Effect.provide(NodeServices.layer)),
  )
})
