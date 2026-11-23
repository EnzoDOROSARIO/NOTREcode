import * as NodeCrypto from '@effect/platform-node/NodeCrypto'
import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, layer } from '@effect/vitest'
import { Context, Effect, Layer, Option, Path } from 'effect'
import type { WorkerMessage } from '../src/worker-events.ts'
import { type WorkflowCommand, workflowCommand } from '../src/workflow-spike/agent-run.ts'
import { crashWorker, fileLines, scratchDir, type WorkerRun, workflowWorker } from './worker-process.ts'

const executed = (events: ReadonlyArray<WorkerMessage>) => events.filter(event => event.type === 'tool-executed').map(event => event.key)
const outcomeOf = (events: ReadonlyArray<WorkerMessage>) => events.find(event => event.type === 'outcome')

const platform = Layer.mergeAll(NodeServices.layer, NodeCrypto.layerDigest)

const runFiles = (steps: ReadonlyArray<string>) =>
  Effect.gen(function* () {
    const dir = yield* scratchDir
    const path = yield* Path.Path
    const file = path.join(dir, 'out.txt')
    const db = path.join(dir, 'workflow.sqlite')
    return {
      db,
      file,
      steps,
      /** A fresh engine and sqlite connection on the same file: a restart, in this process. */
      restart: (command: WorkflowCommand['command'] = 'run') =>
        Effect.gen(function* () {
          const events: Array<WorkerMessage> = []
          yield* workflowCommand({
            db,
            command,
            runId: 'run-1',
            file,
            steps,
            crash: { pauseBefore: Option.none(), pauseAfter: Option.none() },
            emit: event => Effect.sync(() => events.push(event)),
          })
          return events
        }),
    }
  })

type Scenario = 'before-b' | 'after-a' | 'approval'

/**
 * One real OS process for the whole file: it runs every scenario's workflow on its own sqlite file, then
 * gets SIGKILLed once each reached its crash point (or, for `approval`, suspended on the approval).
 */
class CrashedProcess extends Context.Service<
  CrashedProcess,
  { readonly run: WorkerRun; readonly files: (scenario: Scenario) => Effect.Success<ReturnType<typeof runFiles>> }
>()('CrashedProcess') {
  static readonly layer = Layer.effect(
    CrashedProcess,
    Effect.gen(function* () {
      const files = { 'before-b': yield* runFiles(['A', 'B']), 'after-a': yield* runFiles(['A', 'B']), approval: yield* runFiles(['build', 'deploy']) }
      const run = (scenario: Scenario, pause: Record<string, string>) => ({
        id: scenario,
        db: files[scenario].db,
        file: files[scenario].file,
        steps: files[scenario].steps,
        ...pause,
      })
      const crashed = yield* crashWorker({
        worker: workflowWorker,
        commands: [
          { command: run('before-b', { pauseBefore: 'tool:B' }), stopAt: event => event.type === 'paused' },
          { command: run('after-a', { pauseAfter: 'tool:A' }), stopAt: event => event.type === 'paused' },
          { command: run('approval', {}), stopAt: event => event.type === 'outcome' },
        ],
      })
      return { run: crashed, files: (scenario: Scenario) => files[scenario] }
    }),
  ).pipe(Layer.provideMerge(platform))
}

/** Boots Node and the workflow engine in a child under load: longer than the 2 s default, one process for 3 tests. */
layer(CrashedProcess.layer, { concurrent: true, excludeTestServices: true, timeout: '5 seconds' })(
  'spike: effect/workflow on ClusterWorkflowEngine + SingleRunner + @effect/sql-sqlite-node',
  it => {
    it.effect('kill -9 after activity A committed, before B: restart skips A and completes', () =>
      Effect.gen(function* () {
        const crashed = yield* CrashedProcess
        const run = crashed.files('before-b')
        assert.strictEqual(crashed.run.signal, 'SIGKILL')
        assert.deepStrictEqual(executed(crashed.run.eventsOf('before-b')), ['tool:A'])
        const resumed = yield* run.restart()
        assert.deepStrictEqual(executed(resumed), ['tool:B'])
        assert.strictEqual(outcomeOf(resumed)?.output, 'done: A, B')
        assert.deepStrictEqual(yield* fileLines(run.file), ['A', 'B'])
      }),
    )

    it.effect('kill -9 between a side effect and the activity commit duplicates it: activities must be idempotent', () =>
      Effect.gen(function* () {
        const crashed = yield* CrashedProcess
        const run = crashed.files('after-a')
        assert.deepStrictEqual(executed(crashed.run.eventsOf('after-a')), ['tool:A'])
        const resumed = yield* run.restart()
        assert.deepStrictEqual(executed(resumed), ['tool:A', 'tool:B'])
        assert.deepStrictEqual(yield* fileLines(run.file), ['A', 'A', 'B'])
      }),
    )

    it.effect('a DurableDeferred approval completed by another process resumes the run', () =>
      Effect.gen(function* () {
        const crashed = yield* CrashedProcess
        const run = crashed.files('approval')
        assert.strictEqual(outcomeOf(crashed.run.eventsOf('approval'))?.output, null)
        assert.strictEqual((yield* run.restart('poll'))[0]?.result, 'Suspended')
        yield* run.restart('signal')
        const resumed = yield* run.restart()
        assert.strictEqual(outcomeOf(resumed)?.output, 'done: build, deploy')
        assert.deepStrictEqual(yield* fileLines(run.file), ['build', 'deploy'])
      }),
    )

    it.effect('interrupt is recorded durably and applied when the run next replays', () =>
      Effect.gen(function* () {
        const run = yield* runFiles(['build', 'deploy', 'after'])
        assert.strictEqual(outcomeOf(yield* run.restart())?.output, null)
        yield* run.restart('cancel')
        assert.strictEqual(outcomeOf(yield* run.restart())?.interrupted, true)
        assert.strictEqual((yield* run.restart('poll'))[0]?.result, 'Complete:Failure')
        assert.deepStrictEqual(yield* fileLines(run.file), ['build'])
      }),
    )
  },
)
