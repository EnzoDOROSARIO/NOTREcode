import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { makeInboxPlugin } from '@maocode/inbox'
import { inboxList } from '@maocode/inbox/contracts'
import { contribute, definePlugin, type Invocation, type KernelShape, makeKernel, withInvocation } from '@maocode/kernel'
import { human } from '@maocode/kernel-test/invocation'
import { projectChecksPlugin } from '@maocode/project-checks'
import { type CheckDefinition, checksGet, checksRun } from '@maocode/project-checks/contracts'
import { runsPlugin } from '@maocode/runs'
import { runsWatch } from '@maocode/runs/contracts'
import { node } from '@maocode/storage-sqlite/node'
import { threadsPlugin } from '@maocode/threads'
import { messagesList, messagesSend, ThreadsStorageFailure, threadsCreate } from '@maocode/threads/contracts'
import { ShellJobs, toolsCorePlugin, Workspace } from '@maocode/tools-core'
import { workspaceJjPlugin } from '@maocode/workspace-jj'
import { workspacesCreate, workspacesSnapshot } from '@maocode/workspace-jj/contracts'
import { ChildProcess, ChildProcessSpawner } from 'effect/process'
import { Deferred, Effect, Fiber, FileSystem, Layer, Logger, Path, Stream, Tracer } from 'effect'
import { SqlClient } from 'effect/sql'
import {
  type IntegrationEntry,
  type IntegrationQueueOptions,
  integrationsCancel,
  integrationsEnqueue,
  integrationsList,
  integrationsWatch,
  isSettled,
} from '../src/contracts.ts'
import { integrationQueuePlugin } from '../src/index.ts'
import { queueNotificationKinds, queueParkedKind } from '../src/notification.ts'
import { makeEntryStore } from '../src/store.ts'

const installationRoot = '/maocode-installation'
const jjEnvironment = { JJ_USER: 'Maocode Test', JJ_EMAIL: 'test@maocode.local' }
const gitEnvironment = {
  ...jjEnvironment,
  GIT_AUTHOR_NAME: 'Maocode Test',
  GIT_AUTHOR_EMAIL: 'test@maocode.local',
  GIT_COMMITTER_NAME: 'Maocode Test',
  GIT_COMMITTER_EMAIL: 'test@maocode.local',
  GIT_ALLOW_PROTOCOL: 'file',
}

const alice = human('alice', { correlationId: 'test' })
const asThread = (thread: string): Invocation => ({ ...alice, scope: { thread } })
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
  }).pipe(Effect.provide(NodeServices.layer))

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

/** One kernel on `filename`: runs, threads, jj workspaces, the file/shell tools, project checks and the queue. */
/** `declared` is the project's checks (project-checks config); the queue's own `checks` option names ids, so they differ. */
const boot = (
  input: {
    readonly filename: string
    readonly declared?: ReadonlyArray<CheckDefinition>
    /** Load a checks plugin that dies in `checks.run`, to prove a crash is not "no checks declared". */
    readonly checksCrash?: boolean | undefined
    /** Load a thread store whose `messages.send` fails, to prove a recovery that cannot be posted is logged. */
    readonly messagesFail?: boolean | undefined
    /** Load the center with this queue's kind, to prove a parked entry still reaches the person who asked. */
    readonly inbox?: boolean | undefined
  } & IntegrationQueueOptions,
) =>
  Effect.gen(function* () {
    const command = yield* executable('jj')
    const git = yield* executable('git')
    const { filename, declared, checksCrash, messagesFail, inbox, ...options } = input
    // Built for the whole test, not around this effect: a layer provided to `boot` closes its connection when it returns.
    const services = yield* Layer.build(node({ filename }))
    return yield* makeKernel([
      runsPlugin(),
      threadsPlugin,
      workspaceJjPlugin({ command, git: { command: git }, environment: gitEnvironment }),
      toolsCorePlugin(),
      projectChecksPlugin(declared === undefined ? {} : { checks: [...declared] }),
      ...(checksCrash === true ? [crashingChecksPlugin] : []),
      ...(messagesFail === true ? [brokenMessagesPlugin] : []),
      ...(inbox === true ? [makeInboxPlugin({ notificationKinds: [...queueNotificationKinds] })] : []),
      integrationQueuePlugin(options),
    ]).pipe(Effect.provideContext(services))
  })

/** Every span an effect tree starts, by name: a fiber forked from it inherits the tracer, so a pump's own spans show. */
const recordingTracer = () => {
  const spans: Array<string> = []
  return {
    spans,
    tracer: Tracer.make({
      span: options => {
        spans.push(options.name)
        return new Tracer.NativeSpan(options)
      },
    }),
  }
}

/** A thread store whose `messages.send` fails: the queue must log the unsent recovery, not drop it silently. */
const brokenMessagesPlugin = definePlugin({
  id: 'fixture-broken-messages',
  version: '1.0.0',
  setup: Effect.succeed([
    contribute(messagesSend).impl({
      name: 'broken',
      strength: 'force',
      run: () => Effect.fail(new ThreadsStorageFailure({ message: 'the thread store is read-only', hint: 'Fix the database file.' })),
    }),
  ]),
})

/** A project-checks stand-in whose `checks.run` dies: the queue must refuse, never call it "nothing to check". */
const crashingChecksPlugin = definePlugin({
  id: 'fixture-crashing-checks',
  version: '1.0.0',
  setup: Effect.succeed([
    contribute(checksRun).impl({
      name: 'crashing',
      strength: 'force',
      run: () => Effect.die(new Error('the checks runner crashed')),
    }),
  ]),
})

/** A queued entry written straight to the table, for an id this test chose instead of one the queue minted. */
const seededEntry = (input: { readonly id: string; readonly thread: string }): IntegrationEntry => ({
  id: input.id,
  thread: input.thread,
  project: 'proj',
  base: 'main',
  target: 'proj#main',
  status: 'queued',
  runId: null,
  description: null,
  requestedBy: { id: 'alice', kind: 'human', installation: null },
  enqueuedAt: Date.now(),
  startedAt: null,
  settledAt: null,
  checkRunId: null,
  conflicts: [],
  note: null,
})

/** Seeds entries through the queue's own store on the same database file the kernel reads. */
const seedEntries = (filename: string, entries: ReadonlyArray<IntegrationEntry>) =>
  Effect.scoped(
    Effect.gen(function* () {
      const store = makeEntryStore(yield* SqlClient.SqlClient)
      yield* Effect.forEach(entries, entry => store.insert(entry), { discard: true })
    }).pipe(Effect.provide(node({ filename }))),
  )

/** Waits until the integration run `runId` is final: the recovery is logged inside the run, before it ends. */
const runSettled = (kernel: KernelShape, runId: string) =>
  kernel.stream(runsWatch, { runId }).pipe(
    Stream.takeUntil(event => event.event._tag === 'Lifecycle' && ['completed', 'failed', 'cancelled'].includes(event.event.state)),
    Stream.runDrain,
  )

/** A project repository with a `main` bookmark and an empty working-copy change on top of it. */
const initRepo = Effect.gen(function* () {
  const command = yield* executable('jj')
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const root = yield* fs.makeTempDirectoryScoped({ prefix: 'maocode-repo-' })
  yield* jj(command, ['git', 'init'], root)
  yield* fs.writeFileString(path.join(root, 'README.md'), 'base\n')
  yield* jj(command, ['describe', '-m', 'base'], root)
  yield* jj(command, ['bookmark', 'create', 'main', '-r', '@'], root)
  yield* jj(command, ['new'], root)
  return { root, command }
})

const database = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  return path.join(yield* fs.makeTempDirectoryScoped({ prefix: 'maocode-integration-queue-' }), 'queue.db')
})

/** A thread with a workspace branched from `root`, its file changed and snapshotted under `message`. */
const preparedThread = (
  kernel: KernelShape,
  input: { readonly root: string; readonly title: string; readonly file: string; readonly content: string; readonly message: string },
) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const thread = yield* kernel.invoke(threadsCreate, { title: input.title })
    const workspace = yield* kernel.invoke(workspacesCreate, { thread: thread.id, project: input.root }).pipe(withInvocation(asThread(thread.id)))
    yield* fs.writeFileString(path.join(workspace.path, input.file), input.content)
    yield* kernel.invoke(workspacesSnapshot, { thread: thread.id, message: input.message }).pipe(withInvocation(asThread(thread.id)))
    return { id: thread.id, workspace: workspace.path }
  })

interface Watched {
  readonly latest: ReadonlyMap<string, IntegrationEntry>
  /** One entry per target that had two `running` rows at once; empty when the claim holds. */
  readonly overlaps: ReadonlyArray<string>
}

/**
 * Follows `integrations.watch` until `count` entries exist and all settled, remembering every transition. `ready`
 * completes once the collector has started, so a test enqueues after that instead of sleeping. The watch re-sends the
 * current rows when it subscribes, so a transition that happened in between is not lost.
 */
const watchUntilSettled = (kernel: KernelShape, count: number, ready: Deferred.Deferred<void>) => {
  const latest = new Map<string, IntegrationEntry>()
  const running = new Map<string, Set<string>>()
  const overlaps: Array<string> = []
  const started = Stream.fromEffect(Deferred.succeed(ready, void 0).pipe(Effect.ignore)).pipe(Stream.drain)
  const changes = kernel.stream(integrationsWatch, {}).pipe(
    Stream.takeUntil(entry => {
      latest.set(entry.id, entry)
      const ids = running.get(entry.target) ?? new Set<string>()
      if (entry.status === 'running') ids.add(entry.id)
      else ids.delete(entry.id)
      running.set(entry.target, ids)
      if (ids.size > 1) overlaps.push(`${entry.target}: ${[...ids].join(', ')}`)
      return latest.size >= count && [...latest.values()].every(current => isSettled(current.status))
    }),
  )
  return Stream.concat(started, changes).pipe(Stream.runDrain, Effect.as({ latest, overlaps } satisfies Watched))
}

/** Starts the collector, waits until it runs, then lets the test enqueue. */
const collect = (kernel: KernelShape, count: number) =>
  Effect.gen(function* () {
    const ready = yield* Deferred.make<void>()
    const fiber = yield* Effect.forkChild(watchUntilSettled(kernel, count, ready), { startImmediately: true })
    yield* Deferred.await(ready)
    return fiber
  })

/** The host's platform services plus the two services tools-core needs. */
const platform = Layer.mergeAll(NodeServices.layer, Workspace.layer(installationRoot), ShellJobs.layer)

describe('integration queue (real jj)', () => {
  it.live(
    'lands two threads one after the other: the second rebases onto the first and its check sees the first file',
    () =>
      Effect.gen(function* () {
        const { root, command } = yield* initRepo
        const kernel = yield* boot({ filename: yield* database, declared: [{ id: 'has-a', command: '/bin/sh', args: ['-c', 'test -f a.txt'] }] })
        const first = yield* preparedThread(kernel, { root, title: 'first', file: 'a.txt', content: 'a\n', message: 'first lands a.txt' })
        const second = yield* preparedThread(kernel, { root, title: 'second', file: 'b.txt', content: 'b\n', message: 'second adds b.txt' })

        const watched = yield* collect(kernel, 2)
        yield* kernel.invoke(integrationsEnqueue, { thread: first.id }).pipe(withInvocation(asThread(first.id)))
        yield* kernel.invoke(integrationsEnqueue, { thread: second.id }).pipe(withInvocation(asThread(second.id)))
        const outcome = yield* Fiber.join(watched)

        const byThread = new Map([...outcome.latest.values()].map(entry => [entry.thread, entry]))
        assert.strictEqual(byThread.get(first.id)?.status, 'landed', 'the first thread landed')
        assert.strictEqual(byThread.get(second.id)?.status, 'landed', 'the second landed after rebasing onto the first')
        assert.deepStrictEqual(outcome.overlaps, [], 'never two landings on one target at once')
        const one = byThread.get(first.id)
        const two = byThread.get(second.id)
        assert.isAtLeast(two?.startedAt ?? 0, one?.settledAt ?? 0, 'the second started after the first settled')

        const log = yield* jj(command, ['log', '--no-graph', '-r', '::main', '-T', 'description.first_line() ++ "\\n"'], root)
        const lines = log.split('\n').filter(line => line.length > 0)
        assert.isBelow(lines.indexOf('second adds b.txt'), lines.indexOf('first lands a.txt'), "the second's commit sits above the first's")
      }).pipe(Effect.provide(platform)),
    60_000,
  )

  it.live(
    'a conflicted thread parks with the recovery in the thread, and the queue lands the clean thread after it',
    () =>
      Effect.gen(function* () {
        const { root, command } = yield* initRepo
        const kernel = yield* boot({ filename: yield* database, inbox: true })
        const first = yield* preparedThread(kernel, { root, title: 'first', file: 'README.md', content: 'first\n', message: 'first edits README' })
        const second = yield* preparedThread(kernel, { root, title: 'second', file: 'README.md', content: 'second\n', message: 'second edits README' })
        const third = yield* preparedThread(kernel, { root, title: 'third', file: 'c.txt', content: 'c\n', message: 'third adds c.txt' })

        const watched = yield* collect(kernel, 3)
        yield* kernel.invoke(integrationsEnqueue, { thread: first.id }).pipe(withInvocation(asThread(first.id)))
        yield* kernel.invoke(integrationsEnqueue, { thread: second.id }).pipe(withInvocation(asThread(second.id)))
        yield* kernel.invoke(integrationsEnqueue, { thread: third.id }).pipe(withInvocation(asThread(third.id)))
        const outcome = yield* Fiber.join(watched)

        const byThread = new Map([...outcome.latest.values()].map(entry => [entry.thread, entry]))
        assert.strictEqual(byThread.get(first.id)?.status, 'landed')
        const parked = byThread.get(second.id)
        assert.strictEqual(parked?.status, 'conflicted')
        assert.isAtLeast(parked?.conflicts.length ?? 0, 1, 'the conflict is reported on the entry')
        assert.strictEqual(byThread.get(third.id)?.status, 'landed', "a sibling's conflict does not park a clean thread")

        const page = yield* kernel.invoke(messagesList, { thread: second.id, order: 'desc', limit: 20 })
        const text = page.messages
          .filter(message => message.author.id === 'service:integrations')
          .flatMap(message => message.parts.flatMap(part => (part._tag === 'Text' ? [part.text] : [])))
          .join('\n')
        assert.include(text, 'mao integrations enqueue', 'the thread got the recovery command')
        // The person who asked also got one neutral notification: the row appears without the queue knowing the inbox.
        const inbox = yield* kernel.invoke(inboxList, { status: 'all' }).pipe(withInvocation(alice))
        const notices = inbox.items.filter(item => item.notification?.kind === queueParkedKind.id)
        assert.deepStrictEqual(
          notices.map(item => ({ participant: item.participant.id, subject: item.notification?.subject.id })),
          [{ participant: 'alice', subject: parked?.id }],
        )
        // main carries the third thread's work, and the conflicted thread's revision never reached it.
        const landed = yield* jj(command, ['log', '--no-graph', '-r', '::main', '-T', 'description.first_line() ++ "\\n"'], root)
        assert.include(landed, 'third adds c.txt')
        assert.notInclude(landed, 'second edits README')
      }).pipe(Effect.provide(platform)),
    60_000,
  )

  it.live(
    'a failing check refuses the landing: the receipt is failed, main did not move, and the thread is told how to recover',
    () =>
      Effect.gen(function* () {
        const { root, command } = yield* initRepo
        const kernel = yield* boot({ filename: yield* database, declared: [{ id: 'no-bad', command: '/bin/sh', args: ['-c', 'test ! -f bad.txt'] }] })
        const mainBefore = yield* jj(command, ['log', '--no-graph', '-r', 'main', '-T', 'commit_id'], root)
        const thread = yield* preparedThread(kernel, { root, title: 'bad', file: 'bad.txt', content: 'bad\n', message: 'adds bad.txt' })

        const watched = yield* collect(kernel, 1)
        yield* kernel.invoke(integrationsEnqueue, { thread: thread.id }).pipe(withInvocation(asThread(thread.id)))
        const outcome = yield* Fiber.join(watched)

        const entry = [...outcome.latest.values()][0]
        assert.strictEqual(entry?.status, 'refused')
        assert.isString(entry?.checkRunId)
        const receipt = yield* kernel.invoke(checksGet, { runId: entry?.checkRunId ?? '' })
        assert.strictEqual(receipt.status, 'failed')
        assert.strictEqual(yield* jj(command, ['log', '--no-graph', '-r', 'main', '-T', 'commit_id'], root), mainBefore, 'the base did not move')

        const page = yield* kernel.invoke(messagesList, { thread: thread.id, order: 'desc', limit: 20 })
        const text = page.messages
          .filter(message => message.author.id === 'service:integrations')
          .flatMap(message => message.parts.flatMap(part => (part._tag === 'Text' ? [part.text] : [])))
          .join('\n')
        assert.include(text, 'mao checks get')
      }).pipe(Effect.provide(platform)),
    60_000,
  )

  it.live(
    'a checks run that dies refuses the landing with its cause and a recovery, and the base does not move',
    () =>
      Effect.gen(function* () {
        const { root, command } = yield* initRepo
        const kernel = yield* boot({ filename: yield* database, checksCrash: true })
        const mainBefore = yield* jj(command, ['log', '--no-graph', '-r', 'main', '-T', 'commit_id'], root)
        const thread = yield* preparedThread(kernel, { root, title: 'crash', file: 'crashed.txt', content: 'crashed\n', message: 'adds crashed.txt' })

        const watched = yield* collect(kernel, 1)
        yield* kernel.invoke(integrationsEnqueue, { thread: thread.id }).pipe(withInvocation(asThread(thread.id)))
        const outcome = yield* Fiber.join(watched)

        const entry = [...outcome.latest.values()][0]
        assert.strictEqual(entry?.status, 'refused', 'a crashed checks run is not "skipped": the landing is refused')
        assert.isNull(entry?.checkRunId ?? null, 'no receipt was produced')
        assert.include(entry?.note ?? '', 'crashed')
        assert.strictEqual(yield* jj(command, ['log', '--no-graph', '-r', 'main', '-T', 'commit_id'], root), mainBefore, 'the base did not move')

        const page = yield* kernel.invoke(messagesList, { thread: thread.id, order: 'desc', limit: 20 })
        const text = page.messages
          .filter(message => message.author.id === 'service:integrations')
          .flatMap(message => message.parts.flatMap(part => (part._tag === 'Text' ? [part.text] : [])))
          .join('\n')
        assert.include(text, 'the checks could not run', 'the thread is told the checks crashed')
        assert.include(text, 'mao integrations enqueue', 'the thread is told how to recover')
      }).pipe(Effect.provide(platform)),
    60_000,
  )

  it.live(
    'a landing starts one pump per target, not two: the run does not fork a second drain',
    () =>
      Effect.gen(function* () {
        const { root } = yield* initRepo
        const kernel = yield* boot({ filename: yield* database })
        const thread = yield* preparedThread(kernel, { root, title: 'one pump', file: 'pump.txt', content: 'pump\n', message: 'adds pump.txt' })
        const { spans, tracer } = recordingTracer()

        const watched = yield* collect(kernel, 1)
        yield* kernel.invoke(integrationsEnqueue, { thread: thread.id }).pipe(withInvocation(asThread(thread.id)), Effect.provideService(Tracer.Tracer, tracer))
        const outcome = yield* Fiber.join(watched)
        assert.strictEqual([...outcome.latest.values()][0]?.status, 'landed')

        // The entry settles inside the run; give the run's fiber its turns so a pump it forks would have started.
        yield* Effect.forEach(Array.from({ length: 8 }), () => Effect.yieldNow, { discard: true })
        const pumps = spans.filter(name => name === 'integration queue drain')
        assert.strictEqual(pumps.length, 1, `a landing runs one drain; saw ${pumps.length}`)
      }).pipe(Effect.provide(platform)),
    60_000,
  )

  it.live(
    'a recovery that cannot be posted is logged with its reason, not dropped silently',
    () =>
      Effect.gen(function* () {
        const { root } = yield* initRepo
        const kernel = yield* boot({ filename: yield* database, messagesFail: true })
        const first = yield* preparedThread(kernel, { root, title: 'first', file: 'README.md', content: 'first\n', message: 'first edits README' })
        const second = yield* preparedThread(kernel, { root, title: 'second', file: 'README.md', content: 'second\n', message: 'second edits README' })
        const logs: Array<string> = []
        const collector = Logger.make(options => {
          logs.push(String(options.message))
        })
        const capturing = <A, E>(effect: Effect.Effect<A, E>) => effect.pipe(Effect.provideService(Logger.CurrentLoggers, new Set([collector])))

        const watched = yield* collect(kernel, 2)
        yield* capturing(kernel.invoke(integrationsEnqueue, { thread: first.id }).pipe(withInvocation(asThread(first.id))))
        yield* capturing(kernel.invoke(integrationsEnqueue, { thread: second.id }).pipe(withInvocation(asThread(second.id))))
        const outcome = yield* Fiber.join(watched)

        const parked = [...outcome.latest.values()].find(entry => entry.thread === second.id)
        assert.strictEqual(parked?.status, 'conflicted')
        // The warning is logged inside the run, before it ends: wait for the run, not for the settled entry event.
        yield* runSettled(kernel, parked?.runId ?? '')
        assert.isTrue(
          logs.some(line => line.includes('the recovery was not posted')),
          `the unsent recovery is logged; saw ${JSON.stringify(logs)}`,
        )
      }).pipe(Effect.provide(platform)),
    60_000,
  )

  it.live(
    'a queued entry survives a restart and lands on the next boot',
    () =>
      Effect.gen(function* () {
        const { root, command } = yield* initRepo
        const filename = yield* database
        const thread = yield* Effect.scoped(
          Effect.gen(function* () {
            const kernel = yield* boot({ filename, paused: true })
            const prepared = yield* preparedThread(kernel, { root, title: 'durable', file: 'd.txt', content: 'd\n', message: 'adds d.txt' })
            yield* kernel.invoke(integrationsEnqueue, { thread: prepared.id }).pipe(withInvocation(asThread(prepared.id)))
            const queued = yield* kernel.invoke(integrationsList, { thread: prepared.id })
            assert.deepStrictEqual(
              queued.map(entry => entry.status),
              ['queued'],
              'a paused queue holds the entry',
            )
            return prepared.id
          }).pipe(Effect.provide(platform)),
        )
        const mainBefore = yield* jj(command, ['log', '--no-graph', '-r', 'main', '-T', 'commit_id'], root)

        const kernel = yield* boot({ filename })
        const watched = yield* collect(kernel, 1)
        const outcome = yield* Fiber.join(watched)
        assert.strictEqual([...outcome.latest.values()][0]?.status, 'landed', 'the boot resumed the queue')
        assert.notStrictEqual(yield* jj(command, ['log', '--no-graph', '-r', 'main', '-T', 'commit_id'], root), mainBefore)
        const listed = yield* kernel.invoke(integrationsList, { thread })
        assert.deepStrictEqual(
          listed.map(entry => entry.status),
          ['landed'],
        )
      }).pipe(Effect.provide(platform)),
    60_000,
  )

  it.live(
    'cancel takes any unique prefix of at least 8 characters, and refuses a short or shared one with its candidates',
    () =>
      Effect.gen(function* () {
        const filename = yield* database
        const kernel = yield* boot({ filename, paused: true })
        const first = 'aaaaaaaa-1111-4111-8111-111111111111'
        const second = 'aaaaaaaa-2222-4222-8222-222222222222'
        yield* seedEntries(filename, [seededEntry({ id: first, thread: 'thread-one' }), seededEntry({ id: second, thread: 'thread-two' })])

        const short = yield* Effect.flip(kernel.invoke(integrationsCancel, { id: 'aaaa' }))
        assert.strictEqual(short._tag, 'IntegrationIdInvalid')
        if (short._tag === 'IntegrationIdInvalid') {
          assert.strictEqual(short.reason, 'too-short')
          assert.include(short.hint, 'at least the first 8 characters')
        }

        const ambiguous = yield* Effect.flip(kernel.invoke(integrationsCancel, { id: 'aaaaaaaa' }))
        assert.strictEqual(ambiguous._tag, 'IntegrationIdInvalid')
        if (ambiguous._tag === 'IntegrationIdInvalid') {
          assert.strictEqual(ambiguous.reason, 'ambiguous')
          assert.deepStrictEqual([...ambiguous.matches], [first, second], 'the refusal names every candidate')
          assert.include(ambiguous.hint, first)
          assert.include(ambiguous.hint, second)
        }

        const prefixed = yield* kernel.invoke(integrationsCancel, { id: 'aaaaaaaa-2' })
        assert.strictEqual(prefixed.id, second)
        assert.strictEqual(prefixed.status, 'cancelled')
        const byFullId = yield* kernel.invoke(integrationsCancel, { id: first })
        assert.strictEqual(byFullId.status, 'cancelled', 'the full id still works')
        const missing = yield* Effect.flip(kernel.invoke(integrationsCancel, { id: 'deadbeef' }))
        assert.strictEqual(missing._tag, 'IntegrationNotFound')
      }).pipe(Effect.provide(platform)),
    60_000,
  )

  it.live(
    'cancels a queued entry and refuses to cancel it twice',
    () =>
      Effect.gen(function* () {
        const { root } = yield* initRepo
        const kernel = yield* boot({ filename: yield* database, paused: true })
        const thread = yield* preparedThread(kernel, { root, title: 'cancel', file: 'e.txt', content: 'e\n', message: 'adds e.txt' })
        const queued = yield* kernel.invoke(integrationsEnqueue, { thread: thread.id }).pipe(withInvocation(asThread(thread.id)))
        const cancelled = yield* kernel.invoke(integrationsCancel, { id: queued.id })
        assert.strictEqual(cancelled.status, 'cancelled')
        const again = yield* Effect.flip(kernel.invoke(integrationsCancel, { id: queued.id }))
        assert.strictEqual(again._tag, 'IntegrationNotCancellable')
        if (again._tag === 'IntegrationNotCancellable') assert.strictEqual(again.status, 'cancelled')
      }).pipe(Effect.provide(platform)),
    60_000,
  )
})
