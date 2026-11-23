import { join } from 'node:path'
import { assert, describe, it } from '@effect/vitest'
import { Kernel, makeKernel } from '@maocode/kernel'
import { Effect, Fiber } from 'effect'
import { agentPlugin, approvalPolicyPlugin } from '../src/agent-plugins.ts'
import { durableRunsPlugin } from '../src/durable-runs.ts'
import { openJournal } from '../src/journal.ts'
import { runsResume, runsSignal, runsStart, toolsExecute, modelsInvoke } from '../src/operations.ts'
import { planIdentity } from '../src/plan-identity.ts'
import { RunLifecycle } from '../src/run-machine.ts'
import { fileLines, runWorker, scratchDir, type WorkerEvent } from './worker-process.ts'

const executed = (events: ReadonlyArray<WorkerEvent>) =>
  events.filter(event => event.type === 'tool-executed').map(event => `${String(event.key)}:${String(event.outcome)}`)
const outcomeOf = (events: ReadonlyArray<WorkerEvent>) => events.find(event => event.type === 'outcome')

describe('durable runs across process crashes', () => {
  it.live('kill -9 after side effect A committed, before B: the restarted process skips A and completes', () =>
    Effect.gen(function* () {
      const dir = scratchDir()
      const common = ['--db', join(dir, 'journal.sqlite'), '--run-id', 'run-1']
      const file = join(dir, 'out.txt')

      const crashed = yield* runWorker(
        [...common, '--command', 'start', '--prompt', 'A, B', '--file', file, '--pause-before', 'tool:B'],
        event => event.type === 'paused',
      )
      assert.strictEqual(crashed.signal, 'SIGKILL')
      assert.deepStrictEqual(executed(crashed.events), ['tool:A:appended'])
      assert.deepStrictEqual(fileLines(file), ['run-1/tool:A\tA'])

      const resumed = yield* runWorker([...common, '--command', 'resume'])
      assert.deepStrictEqual(executed(resumed.events), ['tool:B:appended'])
      assert.strictEqual(outcomeOf(resumed.events)?.state, 'completed')
      assert.deepStrictEqual(fileLines(file), ['run-1/tool:A\tA', 'run-1/tool:B\tB'])
    }),
  )

  it.live('kill -9 between a side effect and its journal commit: the activity re-runs and reconciles instead of duplicating', () =>
    Effect.gen(function* () {
      const dir = scratchDir()
      const common = ['--db', join(dir, 'journal.sqlite'), '--run-id', 'run-1']
      const file = join(dir, 'out.txt')

      const crashed = yield* runWorker(
        [...common, '--command', 'start', '--prompt', 'A, B', '--file', file, '--pause-after', 'tool:A'],
        event => event.type === 'paused',
      )
      assert.strictEqual(crashed.signal, 'SIGKILL')

      const resumed = yield* runWorker([...common, '--command', 'resume'])
      assert.deepStrictEqual(executed(resumed.events), ['tool:A:reconciled', 'tool:B:appended'])
      assert.deepStrictEqual(fileLines(file), ['run-1/tool:A\tA', 'run-1/tool:B\tB'])
    }),
  )

  it.live('an approval wait survives restart; the signal arrives in another process and the run resumes', () =>
    Effect.gen(function* () {
      const dir = scratchDir()
      const common = ['--db', join(dir, 'journal.sqlite'), '--run-id', 'run-1']
      const file = join(dir, 'out.txt')

      const started = yield* runWorker([...common, '--command', 'start', '--prompt', 'build, deploy', '--file', file])
      assert.strictEqual(started.code, 0)
      assert.deepInclude(outcomeOf(started.events), { state: 'waitingApproval', pendingApproval: 'tool:deploy' })

      const early = yield* runWorker([...common, '--command', 'resume'])
      assert.deepStrictEqual(executed(early.events), [])
      assert.strictEqual(outcomeOf(early.events)?.state, 'waitingApproval')

      const signal = yield* runWorker([...common, '--command', 'signal', '--signal-kind', 'approve', '--signal-id', 'approval-1'])
      const duplicate = yield* runWorker([...common, '--command', 'signal', '--signal-kind', 'approve', '--signal-id', 'approval-1'])
      assert.isTrue(signal.events[0]?.recorded)
      assert.isFalse(duplicate.events[0]?.recorded)

      const resumed = yield* runWorker([...common, '--command', 'resume'])
      assert.deepStrictEqual(executed(resumed.events), ['tool:deploy:appended'])
      assert.strictEqual(outcomeOf(resumed.events)?.state, 'completed')
      assert.deepStrictEqual(fileLines(file), ['run-1/tool:build\tbuild', 'run-1/tool:deploy\tdeploy'])
    }),
  )

  it.live('a run pinned to plugin versions refuses to resume on different ones until the drift is accepted', () =>
    Effect.gen(function* () {
      const dir = scratchDir()
      const common = ['--db', join(dir, 'journal.sqlite'), '--run-id', 'run-1']
      const file = join(dir, 'out.txt')
      yield* runWorker([...common, '--command', 'start', '--prompt', 'deploy', '--file', file])
      yield* runWorker([...common, '--command', 'signal', '--signal-kind', 'approve'])

      const drifted = yield* runWorker([...common, '--command', 'resume', '--agent-version', '2.0.0'])
      const error = drifted.events.find(event => event.type === 'error')
      assert.strictEqual(error?.tag, 'PlanDrift')
      assert.deepInclude(Object(error?.error), {
        missing: ['models.invoke|impl|agent-basics/stub-model@1.0.0', 'tools.execute|impl|agent-basics/append-line@1.0.0'],
        added: ['models.invoke|impl|agent-basics/stub-model@2.0.0', 'tools.execute|impl|agent-basics/append-line@2.0.0'],
      })
      assert.deepStrictEqual(fileLines(file), [])

      const accepted = yield* runWorker([...common, '--command', 'resume', '--agent-version', '2.0.0', '--accept-drift'])
      assert.strictEqual(outcomeOf(accepted.events)?.state, 'completed')
    }),
  )
})

describe('durable runs in one process', () => {
  it.live('cancellation takes effect at the next activity boundary; no later side effect runs', () =>
    Effect.gen(function* () {
      const dir = scratchDir()
      const file = join(dir, 'out.txt')
      const kernel = yield* makeKernel([agentPlugin({ modelLatency: '200 millis' }), durableRunsPlugin({ journal: { path: join(dir, 'journal.sqlite') } })])
      const run = yield* Effect.forkChild(kernel.invoke(runsStart, { runId: 'run-1', prompt: 'A, B', path: file }))
      yield* Effect.sleep('50 millis')
      yield* kernel.invoke(runsSignal, { runId: 'run-1', signalId: 'cancel-1', kind: 'cancel' as const, by: 'alice', reason: 'changed my mind' })
      const outcome = yield* Fiber.join(run)
      assert.deepInclude(outcome, { state: 'cancelled', reason: 'changed my mind' })
      assert.deepStrictEqual(fileLines(file), [])
      const again = yield* kernel.invoke(runsResume, { runId: 'run-1', acceptDrift: false })
      assert.strictEqual(again.state, 'cancelled')
    }),
  )

  it.live('a rejected approval fails the run without running the tool', () =>
    Effect.gen(function* () {
      const dir = scratchDir()
      const file = join(dir, 'out.txt')
      const kernel = yield* makeKernel([agentPlugin(), approvalPolicyPlugin, durableRunsPlugin({ journal: { path: join(dir, 'journal.sqlite') } })])
      const waiting = yield* kernel.invoke(runsStart, { runId: 'run-1', prompt: 'deploy', path: file })
      assert.strictEqual(waiting.state, 'waitingApproval')
      yield* kernel.invoke(runsSignal, { runId: 'run-1', signalId: 'reject-1', kind: 'reject' as const, by: 'alice', reason: 'not on a friday' })
      const outcome = yield* kernel.invoke(runsResume, { runId: 'run-1', acceptDrift: false })
      assert.deepInclude(outcome, { state: 'failed', reason: 'not on a friday' })
      assert.deepStrictEqual(fileLines(file), [])
    }),
  )

  it.live('a superseded driver cannot commit: writes are fenced on the claim epoch', () =>
    Effect.gen(function* () {
      const journal = yield* openJournal({ path: join(scratchDir(), 'journal.sqlite') })
      yield* journal.createRun({ runId: 'run-1', input: '{}', snapshot: RunLifecycle.initial('run-1').persisted, planIdentity: 'x', planManifest: '[]' })
      const stale = yield* journal.claim('run-1')
      const fresh = yield* journal.claim('run-1')
      const error = yield* Effect.flip(journal.commitActivity({ runId: 'run-1', epoch: stale, key: 'tool:A', result: '{}' }))
      assert.strictEqual(error._tag, 'StaleEpoch')
      yield* journal.commitActivity({ runId: 'run-1', epoch: fresh, key: 'tool:A', result: '{}' })
    }),
  )
})

describe('plan identity', () => {
  it.live('explain().planHash is generation-scoped; a content identity is stable across reloads and sees versions', () =>
    Effect.gen(function* () {
      const durable = durableRunsPlugin({ journal: { path: join(scratchDir(), 'journal.sqlite') } })
      const identityOf = Effect.provideServiceEffect(
        planIdentity({ operations: [modelsInvoke, toolsExecute] }),
        Kernel,
        Effect.succeed(yield* makeKernel([agentPlugin(), durable])),
      )

      const kernel = yield* makeKernel([agentPlugin(), durable])
      const before = yield* kernel.explain(toolsExecute)
      const identity = yield* Effect.provideService(planIdentity({ operations: [modelsInvoke, toolsExecute] }), Kernel, kernel)
      yield* kernel.reload([agentPlugin(), durable])
      const sameContent = yield* kernel.explain(toolsExecute)
      assert.notStrictEqual(sameContent.planHash, before.planHash, 'same plugins, new generation, new planHash')
      assert.deepStrictEqual(yield* Effect.provideService(planIdentity({ operations: [modelsInvoke, toolsExecute] }), Kernel, kernel), identity)
      assert.deepStrictEqual(yield* identityOf, identity, 'another kernel instance (a restart) computes the same identity')

      const otherKernel = yield* makeKernel([agentPlugin({ version: '2.0.0' }), durable])
      assert.strictEqual((yield* otherKernel.explain(toolsExecute)).planHash, before.planHash, 'a different plugin version, same planHash')
      assert.notStrictEqual((yield* Effect.provideService(planIdentity({ operations: [modelsInvoke, toolsExecute] }), Kernel, otherKernel)).hash, identity.hash)

      const guarded = yield* makeKernel([agentPlugin(), approvalPolicyPlugin, durable])
      assert.deepStrictEqual(
        yield* Effect.provideService(planIdentity({ operations: [modelsInvoke, toolsExecute] }), Kernel, guarded),
        identity,
        'guards are re-evaluated on the current generation, so they are not part of the pinned identity',
      )
    }),
  )
})
