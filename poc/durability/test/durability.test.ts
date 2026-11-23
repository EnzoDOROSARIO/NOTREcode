import * as NodeCrypto from '@effect/platform-node/NodeCrypto'
import * as NodeServices from '@effect/platform-node/NodeServices'
import { SqliteClient } from '@effect/sql-sqlite-node'
import { assert, describe, it, layer } from '@effect/vitest'
import { contribute, definePlugin, Kernel, type KernelShape, makeKernel } from '@maocode/kernel'
import { Context, Deferred, Effect, Fiber, Layer, Option, Path } from 'effect'
import { agentPlugin, approvalPolicyPlugin } from '../src/agent-plugins.ts'
import { crashPoints } from '../src/crash-points.ts'
import { durableRunsPlugin } from '../src/durable-runs.ts'
import { openJournal } from '../src/journal.ts'
import { modelsInvoke, runsResume, runsSignal, runsStart, toolsExecute } from '../src/operations.ts'
import { planIdentity } from '../src/plan-identity.ts'
import { RunLifecycle } from '../src/run-machine.ts'
import type { WorkerMessage } from '../src/worker-events.ts'
import { crashWorker, fileLines, journalWorker, scratchDir, type WorkerRun } from './worker-process.ts'

const executed = (events: ReadonlyArray<WorkerMessage>) =>
  events.filter(event => event.type === 'tool-executed').map(event => `${String(event.key)}:${String(event.outcome)}`)
const outcomeOf = (events: ReadonlyArray<WorkerMessage>) => events.find(event => event.type === 'outcome')

const platform = Layer.mergeAll(NodeServices.layer, NodeCrypto.layerDigest)

/** A fresh directory with `journal.sqlite` behind the `SqlClient` for the whole body. */
const withJournal = <A, E, R>(body: (dir: string) => Effect.Effect<A, E, R>) =>
  Effect.gen(function* () {
    const dir = yield* scratchDir
    const path = yield* Path.Path
    return yield* Effect.provide(body(dir), SqliteClient.layer({ filename: path.join(dir, 'journal.sqlite') }))
  })

/** Paths for one run: a journal file and the file its tool appends to. */
const runFiles = Effect.gen(function* () {
  const dir = yield* scratchDir
  const path = yield* Path.Path
  return { db: path.join(dir, 'journal.sqlite'), file: path.join(dir, 'out.txt') }
})

/**
 * A restart in this process: a new kernel, plugins and sqlite connection on a journal file. `executed`
 * lists the tool calls this restart made.
 */
const restart = <A, E, R>(options: {
  readonly db: string
  readonly agentVersion?: string
  readonly use: (session: { readonly kernel: KernelShape; readonly executed: () => ReadonlyArray<string> }) => Effect.Effect<A, E, R>
}) =>
  Effect.gen(function* () {
    const events: Array<WorkerMessage> = []
    const record = crashPoints({ pauseBefore: Option.none(), pauseAfter: Option.none(), emit: event => Effect.sync(() => events.push(event)) })
    const plugins = [yield* agentPlugin({ version: options.agentVersion ?? '1.0.0' }), approvalPolicyPlugin, yield* durableRunsPlugin(), record]
    const kernel = yield* makeKernel(plugins)
    return yield* options.use({ kernel, executed: () => executed(events) })
  }).pipe(Effect.scoped, Effect.provide(SqliteClient.layer({ filename: options.db })))

const resume = { runId: 'run-1', acceptDrift: false }
const approve = (signalId: string) => ({ runId: 'run-1', signalId, kind: 'approve' as const, by: 'alice', reason: 'approve from test' })

type Scenario = 'before-b' | 'after-a' | 'approval'

/**
 * One real OS process for the whole file: it starts every scenario's run on its own journal, then gets
 * SIGKILLed once each run reached its crash point (or, for `approval`, parked on the approval). Each test
 * recovers its journal in this process.
 */
class CrashedProcess extends Context.Service<
  CrashedProcess,
  { readonly run: WorkerRun; readonly files: (scenario: Scenario) => { readonly db: string; readonly file: string } }
>()('CrashedProcess') {
  static readonly layer = Layer.effect(
    CrashedProcess,
    Effect.gen(function* () {
      const files = { 'before-b': yield* runFiles, 'after-a': yield* runFiles, approval: yield* runFiles }
      const start = (scenario: Scenario, prompt: string, pause: Record<string, string>) => ({
        id: scenario,
        command: 'start',
        db: files[scenario].db,
        file: files[scenario].file,
        prompt,
        ...pause,
      })
      const run = yield* crashWorker({
        worker: journalWorker,
        commands: [
          { command: start('before-b', 'A, B', { pauseBefore: 'tool:B' }), stopAt: event => event.type === 'paused' },
          { command: start('after-a', 'A, B', { pauseAfter: 'tool:A' }), stopAt: event => event.type === 'paused' },
          { command: start('approval', 'build, deploy', {}), stopAt: event => event.type === 'outcome' },
        ],
      })
      return { run, files: (scenario: Scenario) => files[scenario] }
    }),
  ).pipe(Layer.provideMerge(platform))
}

/** Boots Node and the kernel in a child under load: longer than the 2 s default, still one process for 3 tests. */
layer(CrashedProcess.layer, { concurrent: true, excludeTestServices: true, timeout: '5 seconds' })('durable runs across process crashes', it => {
  it.effect('kill -9 after side effect A committed, before B: the restarted process skips A and completes', () =>
    Effect.gen(function* () {
      const crashed = yield* CrashedProcess
      const { db, file } = crashed.files('before-b')
      assert.strictEqual(crashed.run.signal, 'SIGKILL')
      assert.deepStrictEqual(executed(crashed.run.eventsOf('before-b')), ['tool:A:appended'])
      assert.deepStrictEqual(yield* fileLines(file), ['run-1/tool:A\tA'])

      yield* restart({
        db,
        use: session =>
          Effect.gen(function* () {
            const outcome = yield* session.kernel.invoke(runsResume, resume)
            assert.deepStrictEqual(session.executed(), ['tool:B:appended'])
            assert.strictEqual(outcome.state, 'completed')
          }),
      })
      assert.deepStrictEqual(yield* fileLines(file), ['run-1/tool:A\tA', 'run-1/tool:B\tB'])
    }),
  )

  it.effect('kill -9 between a side effect and its journal commit: the activity re-runs and reconciles instead of duplicating', () =>
    Effect.gen(function* () {
      const crashed = yield* CrashedProcess
      const { db, file } = crashed.files('after-a')
      assert.deepStrictEqual(executed(crashed.run.eventsOf('after-a')), ['tool:A:appended'])

      yield* restart({
        db,
        use: session =>
          Effect.map(session.kernel.invoke(runsResume, resume), () => assert.deepStrictEqual(session.executed(), ['tool:A:reconciled', 'tool:B:appended'])),
      })
      assert.deepStrictEqual(yield* fileLines(file), ['run-1/tool:A\tA', 'run-1/tool:B\tB'])
    }),
  )

  it.effect('an approval wait survives restart; the signal arrives in another process and the run resumes', () =>
    Effect.gen(function* () {
      const crashed = yield* CrashedProcess
      const { db, file } = crashed.files('approval')
      assert.deepInclude(outcomeOf(crashed.run.eventsOf('approval')), { state: 'waitingApproval', pendingApproval: 'tool:deploy' })

      const early = yield* restart({
        db,
        use: session => Effect.map(session.kernel.invoke(runsResume, resume), outcome => ({ outcome, executed: session.executed() })),
      })
      assert.deepStrictEqual(early.executed, [])
      assert.strictEqual(early.outcome.state, 'waitingApproval')

      const signal = yield* restart({ db, use: session => session.kernel.invoke(runsSignal, approve('approval-1')) })
      const duplicate = yield* restart({ db, use: session => session.kernel.invoke(runsSignal, approve('approval-1')) })
      assert.isTrue(signal.recorded)
      assert.isFalse(duplicate.recorded)

      yield* restart({
        db,
        use: session =>
          Effect.gen(function* () {
            const outcome = yield* session.kernel.invoke(runsResume, resume)
            assert.deepStrictEqual(session.executed(), ['tool:deploy:appended'])
            assert.strictEqual(outcome.state, 'completed')
          }),
      })
      assert.deepStrictEqual(yield* fileLines(file), ['run-1/tool:build\tbuild', 'run-1/tool:deploy\tdeploy'])
    }),
  )
})

describe.concurrent('durable runs in one process', () => {
  it.live('a run pinned to plugin versions refuses to resume on different ones until the drift is accepted', () =>
    Effect.gen(function* () {
      const { db, file } = yield* runFiles
      yield* restart({
        db,
        use: session =>
          Effect.andThen(
            session.kernel.invoke(runsStart, { runId: 'run-1', prompt: 'deploy', path: file }),
            session.kernel.invoke(runsSignal, approve('signal-1')),
          ),
      })

      const drift = yield* restart({ db, agentVersion: '2.0.0', use: session => Effect.flip(session.kernel.invoke(runsResume, resume)) })
      if (drift._tag !== 'PlanDrift') return assert.fail(`expected PlanDrift, got ${drift._tag}`)
      assert.deepStrictEqual(drift.missing, ['models.invoke|impl|agent-basics/stub-model@1.0.0', 'tools.execute|impl|agent-basics/append-line@1.0.0'])
      assert.deepStrictEqual(drift.added, ['models.invoke|impl|agent-basics/stub-model@2.0.0', 'tools.execute|impl|agent-basics/append-line@2.0.0'])
      assert.deepStrictEqual(yield* fileLines(file), [])

      const accepted = yield* restart({ db, agentVersion: '2.0.0', use: session => session.kernel.invoke(runsResume, { runId: 'run-1', acceptDrift: true }) })
      assert.strictEqual(accepted.state, 'completed')
    }).pipe(Effect.provide(platform)),
  )

  it.live('cancellation takes effect at the next activity boundary; no later side effect runs', () =>
    withJournal(dir =>
      Effect.gen(function* () {
        const file = (yield* Path.Path).join(dir, 'out.txt')
        const planning = yield* Deferred.make<void>()
        const release = yield* Deferred.make<void>()
        /** Holds the plan model call open so the cancel lands while an activity is in flight. */
        const gate = definePlugin({
          id: 'plan-gate',
          version: '1.0.0',
          setup: Effect.succeed([
            contribute(modelsInvoke).around({
              name: 'gate',
              band: 'outermost',
              wrap: next => input => Effect.andThen(Effect.andThen(Deferred.succeed(planning, undefined), Deferred.await(release)), next(input)),
            }),
          ]),
        })
        const kernel = yield* makeKernel([yield* agentPlugin(), gate, yield* durableRunsPlugin()])
        const run = yield* Effect.forkChild(kernel.invoke(runsStart, { runId: 'run-1', prompt: 'A, B', path: file }))
        yield* Deferred.await(planning)
        yield* kernel.invoke(runsSignal, { runId: 'run-1', signalId: 'cancel-1', kind: 'cancel' as const, by: 'alice', reason: 'changed my mind' })
        yield* Deferred.succeed(release, undefined)
        const outcome = yield* Fiber.join(run)
        assert.deepInclude(outcome, { state: 'cancelled', reason: 'changed my mind' })
        assert.deepStrictEqual(yield* fileLines(file), [])
        const again = yield* kernel.invoke(runsResume, { runId: 'run-1', acceptDrift: false })
        assert.strictEqual(again.state, 'cancelled')
      }),
    ).pipe(Effect.provide(platform)),
  )

  it.live('a rejected approval fails the run without running the tool', () =>
    withJournal(dir =>
      Effect.gen(function* () {
        const file = (yield* Path.Path).join(dir, 'out.txt')
        const kernel = yield* makeKernel([yield* agentPlugin(), approvalPolicyPlugin, yield* durableRunsPlugin()])
        const waiting = yield* kernel.invoke(runsStart, { runId: 'run-1', prompt: 'deploy', path: file })
        assert.strictEqual(waiting.state, 'waitingApproval')
        yield* kernel.invoke(runsSignal, { runId: 'run-1', signalId: 'reject-1', kind: 'reject' as const, by: 'alice', reason: 'not on a friday' })
        const outcome = yield* kernel.invoke(runsResume, { runId: 'run-1', acceptDrift: false })
        assert.deepInclude(outcome, { state: 'failed', reason: 'not on a friday' })
        assert.deepStrictEqual(yield* fileLines(file), [])
      }),
    ).pipe(Effect.provide(platform)),
  )

  it.live('a superseded driver cannot commit: writes are fenced on the claim epoch', () =>
    withJournal(() =>
      Effect.gen(function* () {
        const journal = yield* openJournal()
        yield* journal.createRun({ runId: 'run-1', input: '{}', snapshot: RunLifecycle.initial('run-1').persisted, planIdentity: 'x', planManifest: '[]' })
        const stale = yield* journal.claim('run-1')
        const fresh = yield* journal.claim('run-1')
        const error = yield* Effect.flip(journal.commitActivity({ runId: 'run-1', epoch: stale, key: 'tool:A', result: '{}' }))
        assert.strictEqual(error._tag, 'StaleEpoch')
        yield* journal.commitActivity({ runId: 'run-1', epoch: fresh, key: 'tool:A', result: '{}' })
      }),
    ).pipe(Effect.provide(platform)),
  )
})

describe.concurrent('plan identity', () => {
  it.live('explain().planHash is generation-scoped; a content identity is stable across reloads and sees versions', () =>
    withJournal(() =>
      Effect.gen(function* () {
        const durable = yield* durableRunsPlugin()
        const agent = yield* agentPlugin()
        const identityOf = (kernel: typeof Kernel.Service) => Effect.provideService(planIdentity({ operations: [modelsInvoke, toolsExecute] }), Kernel, kernel)
        const restarted = yield* makeKernel([agent, durable])

        const kernel = yield* makeKernel([agent, durable])
        const before = yield* kernel.explain(toolsExecute)
        const identity = yield* identityOf(kernel)
        yield* kernel.reload([yield* agentPlugin(), durable])
        const sameContent = yield* kernel.explain(toolsExecute)
        assert.notStrictEqual(sameContent.planHash, before.planHash, 'same plugins, new generation, new planHash')
        assert.deepStrictEqual(yield* identityOf(kernel), identity)
        assert.deepStrictEqual(yield* identityOf(restarted), identity, 'another kernel instance (a restart) computes the same identity')

        const otherKernel = yield* makeKernel([yield* agentPlugin({ version: '2.0.0' }), durable])
        assert.strictEqual((yield* otherKernel.explain(toolsExecute)).planHash, before.planHash, 'a different plugin version, same planHash')
        assert.notStrictEqual((yield* identityOf(otherKernel)).hash, identity.hash)

        const guarded = yield* makeKernel([agent, approvalPolicyPlugin, durable])
        assert.deepStrictEqual(
          yield* identityOf(guarded),
          identity,
          'guards are re-evaluated on the current generation, so they are not part of the pinned identity',
        )
      }),
    ).pipe(Effect.provide(platform)),
  )
})
