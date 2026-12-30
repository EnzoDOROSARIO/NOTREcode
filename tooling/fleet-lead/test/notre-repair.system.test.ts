import { makeKernelWithBus } from '../../../packages/events-bus/src/testing.ts'
import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { type Invocation, withInvocation } from '@notrecode/kernel/invocation'
import { type KernelShape } from '@notrecode/kernel/kernel-service'
import { human } from '../../../packages/kernel/test/invocation.ts'
import { projectChecksPlugin } from '../../../plugins/project-checks/src/index.ts'
import { type CheckDefinition, checksGet } from '../../../plugins/project-checks/src/contracts.ts'
import { runsPlugin } from '../../../plugins/runs/src/index.ts'
import { runsGet, runsList } from '../../../plugins/runs/src/contracts.ts'
import { SqlitePlatform } from '../../../packages/storage/src/platform-sqlite.ts'
import { threadsPlugin } from '../../../plugins/threads/src/index.ts'
import { messagesList, threadsCreate } from '../../../plugins/threads/src/contracts.ts'
import { ShellJobs, toolsCorePlugin, Workspace } from '../../../plugins/tools-core/src/index.ts'
import { workspacePlugin } from '../../../plugins/workspace/src/index.ts'
import { workspacesCreate, workspacesRevision, workspacesSnapshot } from '../../../plugins/workspace/src/contracts.ts'
import { ChildProcess, ChildProcessSpawner } from 'effect/process'
import { Effect, FileSystem, Layer, Path, Schedule, Schema, Stream } from 'effect'
import { SqlClient } from 'effect/sql'
import { agentLoopPlugin } from '../../../plugins/agent-loop/src/index.ts'
import { budgetsPlugin } from '../../../plugins/budgets/src/index.ts'
import { type IntegrationEntry, integrationsEnqueue, integrationsList } from '../../../plugins/integration-queue/src/contracts.ts'
import { integrationQueuePlugin } from '../../../plugins/integration-queue/src/index.ts'
import { makeEntryStore } from '../../../plugins/integration-queue/src/store.ts'
import { modelsPlugin, scriptedModels } from '../../../plugins/models/src/index.ts'
import { plansApprove, plansCancel, plansGet, plansPlugin } from '../../../plugins/plans/src/index.ts'
import { fleetOrdersRepair, notreRepairPlugin, repairRecordFileOf, RepairRecord, repairRunIdOf } from '../notre-repair.ts'

/**
 * A parked native landing opens at most one owner-gated repair. The order is refused on a scratch JJ repository by a
 * check that fails for real, and the plugin is driven on that real installation: a duplicate delivery, a second refusal
 * of the same order, a restart and a stale review each find the repair that exists instead of a second one; an agent, a
 * guest and an unrelated peer are denied before anything is created; the owner's approval runs exactly one scripted
 * round, and nothing is enqueued, pushed or landed by the tool.
 *
 * The kernel is the products' own: runs, threads, a real `workspace`, the project's checks, the queue that refuses the
 * entry, the plans engine, the agent loop with a scripted model, budgets, and this plugin. 180 s bounds a hang; nothing
 * here asserts anything about speed.
 */
const deadline = 180_000

const alice = human('alice', { correlationId: 'notre-repair' })
const bob = human('bob', { correlationId: 'notre-repair-peer' })
const asThread = (thread: string): Invocation => ({ ...alice, scope: { thread } })
const agentIn = (thread: string): Invocation => ({
  participant: { id: 'agent:default', kind: 'agent', onBehalfOf: { id: 'alice', kind: 'human' } },
  scope: { thread },
  correlationId: 'notre-repair-agent',
})

/** The lane a repair is approved on: the landing bookmark the queue integrates onto in this scratch project. */
const lane = 'main'

/** The checked-in file the refused attempt adds: the check fails while it exists, so the gate refuses the landing. */
const failingCheck: CheckDefinition = {
  id: 'no-bad',
  command: '/bin/sh',
  args: ['-c', 'echo bad.txt is here; test ! -f bad.txt'],
  required: true,
}

const jjEnvironment = { JJ_USER: 'Notrecode Test', JJ_EMAIL: 'test@notrecode.local' }
const gitEnvironment = {
  ...jjEnvironment,
  GIT_AUTHOR_NAME: 'Notrecode Test',
  GIT_AUTHOR_EMAIL: 'test@notrecode.local',
  GIT_COMMITTER_NAME: 'Notrecode Test',
  GIT_COMMITTER_EMAIL: 'test@notrecode.local',
  GIT_ALLOW_PROTOCOL: 'file',
}

/** The absolute path of an installed binary: a spawned command gets one, which keeps these tests fast on Nix. */
const executable = (name: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    for (const directory of (globalThis.process.env.PATH ?? '').split(':')) {
      if (directory.length === 0) continue
      const candidate = path.join(directory, name)
      if (yield* fs.exists(candidate).pipe(Effect.orElseSucceed(() => false))) return candidate
    }
    return yield* Effect.die(new Error(`${name} is not installed on PATH`))
  })

/** `jj --no-pager <args>` in `cwd`, with the test identity in the child environment. Dies on a non-zero exit. */
const jj = (command: string, args: ReadonlyArray<string>, cwd: string) =>
  Effect.gen(function* () {
    const spawner = yield* ChildProcessSpawner.ChildProcessSpawner
    return yield* Effect.scoped(
      Effect.gen(function* () {
        const handle = yield* spawner.spawn(
          ChildProcess.make(command, ['--no-pager', '--color', 'never', ...args], { cwd, env: jjEnvironment, extendEnv: true }),
        )
        const [exitCode, stdout] = yield* Effect.all([handle.exitCode, Stream.mkString(Stream.decodeText(handle.stdout))], { concurrency: 2 })
        if (Number(exitCode) !== 0) return yield* Effect.die(new Error(`jj ${args.join(' ')} exited ${Number(exitCode)}: ${stdout}`))

        return stdout.trim()
      }),
    )
  })

/** A scratch project repository on `main` with an empty working-copy change on top of it. */
const initRepo = Effect.gen(function* () {
  const command = yield* executable('jj')
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const root = yield* fs.makeTempDirectoryScoped({ prefix: 'notrecode-repair-repo-' })
  yield* Effect.addFinalizer(() => fs.remove(`${root}-threads`, { recursive: true, force: true }).pipe(Effect.ignore))
  yield* jj(command, ['git', 'init'], root)
  // The landing queue reads its own address from the repository, without this test's environment.
  yield* jj(command, ['config', 'set', '--repo', 'user.name', jjEnvironment.JJ_USER], root)
  yield* jj(command, ['config', 'set', '--repo', 'user.email', jjEnvironment.JJ_EMAIL], root)
  yield* fs.writeFileString(path.join(root, 'README.md'), 'base\n')
  yield* jj(command, ['describe', '-m', 'base'], root)
  yield* jj(command, ['bookmark', 'create', 'main', '-r', '@'], root)
  yield* jj(command, ['new'], root)

  return { root, command }
})

/** The scripts and data of one installation: the SQLite file, the data dir a repair order is recorded in, and its home. */
const installation = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const home = yield* fs.makeTempDirectoryScoped({ prefix: 'notrecode-repair-home-' })
  const dataDir = path.join(home, 'data')
  yield* fs.makeDirectory(dataDir, { recursive: true })

  return { home, dataDir, filename: path.join(dataDir, 'notrecode.sqlite') }
})

/** One process lifetime: the products a refused landing and its repair need, and the scripted model that counts rounds. */
const boot = (input: { readonly filename: string; readonly calls: { count: number }; readonly dataDir: string; readonly workspace: string }) =>
  Effect.gen(function* () {
    const command = yield* executable('jj')
    const git = yield* executable('git')
    const services = yield* Layer.build(SqlitePlatform.node({ filename: input.filename }))
    const tools = yield* Layer.build(Layer.merge(Workspace.layer(input.workspace), ShellJobs.layer))
    const kernel = yield* makeKernelWithBus([
      runsPlugin(),
      threadsPlugin,
      workspacePlugin({ command, git: { command: git }, environment: gitEnvironment }),
      toolsCorePlugin(),
      projectChecksPlugin({ checks: [failingCheck] }),
      modelsPlugin(),
      scriptedModels({
        turns: [
          () => {
            input.calls.count += 1
            return { text: ['Repaired the owned file and re-ran the checks.'] }
          },
        ],
        repeat: true,
      }),
      agentLoopPlugin({ defaultModel: 'scripted/default' }),
      plansPlugin(),
      budgetsPlugin({ budgets: [{ id: 'repair', scope: 'installation', metric: 'costMicros', window: 'day', limit: 5_000_000 }] }),
      integrationQueuePlugin({}),
      notreRepairPlugin({ ownerId: alice.participant.id, lane, dataDir: input.dataDir, triggerParticipant: 'trigger:repair' }),
    ]).pipe(Effect.provideContext(services), Effect.provideContext(tools))

    return { kernel }
  })

/** A thread branched from `root`, its file changed and snapshotted: the attempt a landing is refused for. */
const preparedThread = (kernel: KernelShape, input: { readonly root: string; readonly title: string }) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const thread = yield* kernel.invoke(threadsCreate, { title: input.title })
    const workspace = yield* kernel.invoke(workspacesCreate, { thread: thread.id, project: input.root }).pipe(withInvocation(asThread(thread.id)))
    yield* fs.writeFileString(path.join(workspace.path, 'bad.txt'), 'bad\n')
    yield* kernel.invoke(workspacesSnapshot, { thread: thread.id, message: 'adds bad.txt' }).pipe(withInvocation(asThread(thread.id)))

    return { id: thread.id, workspace: workspace.path }
  })

/** Waits until the thread's newest entry settles: the queue refuses it on the failing check, never landing it. */
const refusedEntry = (kernel: KernelShape, thread: string) =>
  Effect.gen(function* () {
    yield* kernel.invoke(integrationsEnqueue, { thread }).pipe(withInvocation(asThread(thread)))
    const settled = yield* kernel.invoke(integrationsList, { thread }).pipe(
      Effect.repeat({
        until: (entries: ReadonlyArray<{ readonly status: string }>) =>
          entries.length > 0 && entries.every(entry => entry.status !== 'queued' && entry.status !== 'running'),
        schedule: Schedule.spaced('25 millis'),
      }),
    )
    const entry = settled[0]
    assert.isDefined(entry)
    if (entry === undefined) return yield* Effect.die(new Error('the queue produced no entry'))

    assert.strictEqual(entry.status, 'refused', `the failing check refused the landing: ${entry.note ?? ''}`)
    return entry
  })

/**
 * A refused entry written straight to the queue's own store: the row a stale event names, for the cases where the
 * queue's gate is not what is under test. The same insert the queue's own harness uses.
 */
const seedRefusedEntry = (input: { readonly filename: string; readonly entry: IntegrationEntry }) =>
  Effect.scoped(
    Effect.gen(function* () {
      const store = makeEntryStore(yield* SqlClient.SqlClient)
      yield* store.insert(input.entry)
    }).pipe(Effect.provide(SqlitePlatform.node({ filename: input.filename }))),
  )

/** The owner-reviewed order a person records for one entry: R22's hand-back, at the tip the workspace was reviewed at. */
const reviewedOf = (input: { readonly thread: string; readonly tip: string; readonly landing: string; readonly orderKey: string }) => ({
  key: input.orderKey,
  thread: input.thread,
  landing: input.landing,
  tip: input.tip,
  own: ['bad.txt'] as const,
  reviewedBy: { id: alice.participant.id, kind: 'human' as const, installation: null },
  verdict: 'allowed' as const,
})

const writeRepairOrder = (fs: FileSystem.FileSystem, input: { readonly dataDir: string; readonly entryId: string; readonly record: RepairRecord }) =>
  Effect.gen(function* () {
    const file = repairRecordFileOf({ dataDir: input.dataDir, entryId: input.entryId })
    yield* fs.makeDirectory(`${input.dataDir}/fleet-repair`, { recursive: true })
    yield* fs.writeFileString(file, Schema.encodeSync(Schema.fromJsonString(RepairRecord))(input.record))

    return file
  })

/** The thread's current revision: what the review pinned. */
const revisionOf = (kernel: KernelShape, thread: string) => kernel.invoke(workspacesRevision, { thread }).pipe(withInvocation(asThread(thread)))

const planRuns = (kernel: KernelShape, calls: { count: number }) =>
  Effect.gen(function* () {
    const runs = yield* kernel.invoke(runsList, { kind: 'plan.run' })

    return { runs, turns: calls.count }
  })

/** The one repairable fixture: a scratch JJ repo, its refused landing, and the reviewed order for the same order key. */
const repairable = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem
  const installationOf = yield* installation
  const calls = { count: 0 }
  const { root } = yield* initRepo
  const { kernel } = yield* boot({ filename: installationOf.filename, calls, dataDir: installationOf.dataDir, workspace: root })
  const thread = yield* preparedThread(kernel, { root, title: 'parked repair' })
  const entry = yield* refusedEntry(kernel, thread.id)
  const revision = yield* revisionOf(kernel, thread.id)

  assert.strictEqual(entry.base, lane, 'the entry lands onto the bookmark the configured lane names')
  const order: RepairRecord = {
    version: 1,
    lane,
    reviewed: reviewedOf({ thread: thread.id, tip: revision.commitId, landing: lane, orderKey: 'parked-order-01' }),
    budgetMicros: 250_000,
  }
  return { fs, installation: installationOf, calls, root, kernel, thread, entry, revision, order }
})

describe('fleet orders: one owner-gated repair per parked order', () => {
  // 180 s: a real jj repo, a real refused queue entry and the plans engine with a scripted model.
  it.live(
    'opens one plan for a duplicate delivery and a second refusal, holds the stale and unauthorized ones, and runs one round only after approval',
    () =>
      Effect.gen(function* () {
        const fixture = yield* repairable
        const { fs, kernel, thread, entry, revision, order } = fixture
        const file = yield* writeRepairOrder(fs, { dataDir: fixture.installation.dataDir, entryId: entry.id, record: order })
        const runId = repairRunIdOf(order.reviewed.key)

        // The owner opens the repair: one plan, no turn, nothing posted.
        const opened = yield* kernel.invoke(fleetOrdersRepair, { entryId: entry.id, lane }).pipe(withInvocation(alice))
        assert.strictEqual(opened.state, 'started', `the owner opened the reviewed repair: ${opened.message}`)
        assert.isNotNull(opened.planId)
        assert.strictEqual(opened.runId, runId, 'the intent is keyed by the original order')
        assert.strictEqual(opened.receiptId, entry.checkRunId)
        const beforeApproval = yield* planRuns(kernel, fixture.calls)
        assert.lengthOf(beforeApproval.runs, 1, 'exactly one plan run exists')
        assert.strictEqual(beforeApproval.turns, 0, 'no model turn ran before a person approved')
        const waiting = yield* kernel.invoke(plansGet, { threadId: thread.id }).pipe(withInvocation(alice))
        assert.strictEqual(waiting.phase, 'waiting', 'the plan parks on its owner gate')
        const posted = yield* kernel.invoke(messagesList, { thread: thread.id, limit: 100 }).pipe(withInvocation(alice))
        const instructions = posted.messages.filter(message => message.parts.some(part => part._tag === 'Extension' && part.kind === 'plan.step'))
        assert.deepStrictEqual(instructions, [], 'the gate posted no plan instruction')

        // A duplicate delivery of the same event finds the repair that exists.
        const duplicate = yield* kernel.invoke(fleetOrdersRepair, { entryId: entry.id, lane }).pipe(withInvocation(alice))
        assert.strictEqual(duplicate.state, 'existing')
        assert.strictEqual(duplicate.planId, opened.planId)
        const afterDuplicate = yield* planRuns(kernel, fixture.calls)
        assert.lengthOf(afterDuplicate.runs, 1, 'a duplicate delivery opened no second plan')
        assert.strictEqual(afterDuplicate.turns, 0)

        // A second refusal of the same order: a new attempt thread is refused, the first plan is cancelled, so a fresh
        // plan on that other thread *could* start — the order key must stop it anyway.
        const secondThread = yield* preparedThread(kernel, { root: fixture.root, title: 'parked repair again' })
        const secondRevision = yield* revisionOf(kernel, secondThread.id)
        const secondEntry = yield* refusedEntry(kernel, secondThread.id)
        assert.notStrictEqual(secondEntry.id, entry.id)
        yield* kernel.invoke(plansCancel, { threadId: thread.id }).pipe(withInvocation(alice))
        const secondOrder: RepairRecord = {
          ...order,
          reviewed: reviewedOf({ thread: secondThread.id, tip: secondRevision.commitId, landing: lane, orderKey: order.reviewed.key }),
        }
        yield* writeRepairOrder(fs, { dataDir: fixture.installation.dataDir, entryId: secondEntry.id, record: secondOrder })
        const second = yield* kernel.invoke(fleetOrdersRepair, { entryId: secondEntry.id, lane }).pipe(withInvocation(alice))
        assert.strictEqual(second.state, 'existing', `a second refusal of the same order opens no new repair: ${second.message}`)
        assert.strictEqual(second.runId, runId)
        const afterSecond = yield* planRuns(kernel, fixture.calls)
        assert.lengthOf(afterSecond.runs, 1, 'the order spent its one repair')
        assert.strictEqual(afterSecond.turns, 0)

        // A stale review (the reviewed tip is not the workspace's tip any more) is a hold: no plan, no turn.
        const staleOrder: RepairRecord = { ...order, reviewed: { ...order.reviewed, key: 'parked-order-stale', tip: 'f'.repeat(40) } }
        const staleEntry = yield* seedRefusedEntry({
          filename: fixture.installation.filename,
          entry: { ...secondEntry, id: 'entry-stale-01', thread: order.reviewed.thread, checkRunId: entry.checkRunId, runId: null },
        }).pipe(Effect.as({ id: 'entry-stale-01' }))
        yield* writeRepairOrder(fs, { dataDir: fixture.installation.dataDir, entryId: staleEntry.id, record: staleOrder })
        const stale = yield* kernel.invoke(fleetOrdersRepair, { entryId: staleEntry.id, lane }).pipe(withInvocation(alice))
        assert.strictEqual(stale.state, 'hold')
        assert.include(stale.message, 'not the reviewed tip')
        assert.isNull(stale.planId)
        const afterStale = yield* planRuns(kernel, fixture.calls)
        assert.lengthOf(afterStale.runs, 1)
        assert.strictEqual(afterStale.turns, 0)

        // Unreviewed: no recorded order at all is a hold, and the file the reviewed one lived at is what absence means.
        const unreviewedEntry = yield* seedRefusedEntry({
          filename: fixture.installation.filename,
          entry: { ...secondEntry, id: 'entry-unreviewed-01', thread: order.reviewed.thread, checkRunId: entry.checkRunId, runId: null },
        }).pipe(Effect.as({ id: 'entry-unreviewed-01' }))
        const unreviewed = yield* kernel.invoke(fleetOrdersRepair, { entryId: unreviewedEntry.id, lane }).pipe(withInvocation(alice))
        assert.strictEqual(unreviewed.state, 'hold')
        assert.include(unreviewed.message, 'No owner-reviewed repair order')
        assert.isNull(unreviewed.runId, 'a hold decided before the intent creates no run')
        assert.isTrue(yield* fs.exists(file), 'the reviewed order file is untouched')
        assert.strictEqual(revision.commitId, order.reviewed.tip, 'the reviewed tip still names the workspace the review saw')

        // Authority: an agent, a peer and a guest are denied before anything is created.
        for (const [who, invocation] of [
          ['an agent', agentIn(thread.id)],
          ['an unrelated peer', bob],
          ['an unrelated worker', { ...bob, participant: { id: 'worker:01', kind: 'worker' as const } }],
        ] as const) {
          const denied = yield* Effect.flip(kernel.invoke(fleetOrdersRepair, { entryId: entry.id, lane }).pipe(withInvocation(invocation)))
          assert.strictEqual(denied._tag, 'OperationDenied', `${who} is denied`)
          if (denied._tag !== 'OperationDenied') continue
          assert.isAbove(denied.reason.length, 0, `${who} is told why`)
          assert.include(denied.hint, 'owner', `${who} is told who may open it`)
        }
        const afterDenials = yield* planRuns(kernel, fixture.calls)
        assert.lengthOf(afterDenials.runs, 1, 'a denial opened no plan')
        assert.strictEqual(afterDenials.turns, 0)

        // A second kernel on the same installation: the intent is durable, so a restart finds the same repair.
        // The plan the cancelled thread held is gone, so only the run id can stop a second one.
        const reopened = yield* boot({
          filename: fixture.installation.filename,
          calls: { count: 0 },
          dataDir: fixture.installation.dataDir,
          workspace: fixture.root,
        })
        const afterRestart = yield* reopened.kernel.invoke(fleetOrdersRepair, { entryId: secondEntry.id, lane }).pipe(withInvocation(alice))
        assert.strictEqual(afterRestart.state, 'existing', `a restart finds the existing repair: ${afterRestart.message}`)
        assert.strictEqual(afterRestart.runId, runId)
        const runsAfterRestart = yield* reopened.kernel.invoke(runsList, { kind: 'plan.run' })
        assert.lengthOf(runsAfterRestart, 1, 'a restart opened no second plan')
        assert.strictEqual(
          yield* reopened.kernel.invoke(runsGet, { runId }).pipe(Effect.map(detail => detail.kind)),
          'fleetOrders.repair',
          'the intent is a durable run of this plugin’s kind',
        )
      }).pipe(Effect.provide(NodeServices.layer)),
    deadline,
  )

  // 180 s: a real jj repo, a refused gate, one owner approval and the scripted round the checks then judge.
  it.live(
    'runs no turn before the owner approves, then exactly one bounded round, and never enqueues or lands anything itself',
    () =>
      Effect.gen(function* () {
        const fixture = yield* repairable
        const { fs, kernel, thread, entry, order } = fixture
        yield* writeRepairOrder(fs, { dataDir: fixture.installation.dataDir, entryId: entry.id, record: order })

        const opened = yield* kernel.invoke(fleetOrdersRepair, { entryId: entry.id, lane }).pipe(withInvocation(alice))
        assert.strictEqual(opened.state, 'started')
        assert.strictEqual(fixture.calls.count, 0, 'nothing ran before the approval')

        // The agent behind the round cannot answer its own gate.
        const denied = yield* Effect.flip(
          kernel
            .invoke(plansApprove, { id: (yield* kernel.invoke(plansGet, { threadId: thread.id })).plan?.plan.id ?? '', key: 'approve-repair' })
            .pipe(withInvocation(agentIn(thread.id))),
        )
        assert.isDefined(denied)
        assert.strictEqual(fixture.calls.count, 0, 'a refused approval ran no model')

        // The owner approves: one round, judged by the checks, and the red gate parks it instead of spending a second.
        const approval = yield* kernel.invoke(plansGet, { threadId: thread.id }).pipe(withInvocation(alice))
        const openedPlan = approval.plan?.plan.id ?? ''
        assert.notStrictEqual(openedPlan, '')
        yield* kernel.invoke(plansApprove, { id: openedPlan, key: 'approve-repair' }).pipe(withInvocation(alice))
        const repaired = yield* kernel.invoke(plansGet, { threadId: thread.id }).pipe(
          withInvocation(alice),
          Effect.repeat({
            until: (plan: { readonly steps: ReadonlyArray<{ readonly key: string; readonly rounds: number; readonly state: string }> }) =>
              plan.steps.some(step => step.key === 'repair-once' && step.rounds === 1 && step.state !== 'running'),
            schedule: Schedule.spaced('25 millis'),
          }),
          Effect.timeout('90 seconds'),
        )
        assert.deepStrictEqual(
          repaired.steps.map(step => [step.key, step.state, step.rounds]),
          [
            ['approve-repair', 'done', 1],
            ['repair-once', 'waiting', 1],
          ],
          'exactly one repair round ran, and the still-red checks parked it',
        )
        assert.strictEqual(fixture.calls.count, 1, 'exactly one model turn, and no second round')

        // The plugin itself enqueued nothing, pushed nothing and created no landing run: only the thread’s own entries.
        const entries = yield* kernel.invoke(integrationsList, { thread: thread.id }).pipe(withInvocation(alice))
        assert.isTrue(
          entries.every(one => one.status === 'refused'),
          'no entry was enqueued or re-enqueued by the repair',
        )
        const kinds = (yield* kernel.invoke(runsList, { threadId: thread.id })).map(run => run.kind)
        assert.include(kinds, 'plan.run')
        assert.strictEqual(
          kinds.filter(kind => kind.startsWith('integration')).length,
          1,
          'the only integration run is the enqueue that was refused: the repair opened no landing run',
        )
        const receipts = yield* kernel.invoke(checksGet, { runId: entry.checkRunId ?? '', threadId: thread.id }).pipe(withInvocation(alice))
        assert.strictEqual(receipts.status, 'failed', 'the receipt the repair was aimed at is the gate that refused the landing')
        const outcome = yield* kernel.invoke(runsGet, { runId: opened.runId ?? '' })
        assert.strictEqual(outcome.kind, 'fleetOrders.repair')
      }).pipe(Effect.provide(NodeServices.layer)),
    deadline,
  )
})
