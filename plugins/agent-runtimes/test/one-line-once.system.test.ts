import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it, vi } from '@effect/vitest'
import { agentRun } from '@notrecode/agent-loop'
import { contribute } from '@notrecode/kernel/contribution'
import { Kernel } from '@notrecode/kernel/kernel-service'
import { definePlugin } from '@notrecode/kernel/plugin'
import { runsGet, runsList, runsStart } from '@notrecode/runs'
import { harnessProcesses } from '@notrecode/agent-runtime-contracts/harness-processes'
import { ExternalTurnInput } from '@notrecode/agent-runtime-contracts/turn'
import { usageReport } from '@notrecode/runtime-contracts/usage'
import { messagesSend, threadsCreate, type Message } from '@notrecode/threads/contracts'
import { Deferred, Effect, Fiber, FileSystem, Option, Path, Queue, Schedule, Schema, Stream } from 'effect'
import { ChildProcess } from 'effect/process'
import { KeeperClient } from '../src/keeper/client.ts'
import { firstBootInSetup, messagesOf, scratch, session, textOf } from './harness.ts'
import { type TurnServerCommand, TurnServerEvent, type TurnServerOptions } from './turn-server.ts'

/**
 * Two servers drive the turns of one home (`notre serve` and the shared `notre daemon`), and each may read the same warm
 * session: 2,943 messages were stored twice in the six days before 2026-12-23, answers and tool calls included. What one
 * server knows of the lines it read is its own memory, so only the store can say that a line was already posted.
 */
firstBootInSetup()

/** The plugins as a second process has them: every module evaluated again, on a process state of its own. */
const secondServer = Effect.promise(async () => {
  const own = globalThis.__notrecodeProcessState
  globalThis.__notrecodeProcessState = undefined
  vi.resetModules()
  try {
    return (await import('./harness.ts')).session
  } finally {
    globalThis.__notrecodeProcessState = own
  }
})

const wakesOf = (threadId: string) =>
  Effect.gen(function* () {
    const kernel = yield* Kernel
    const runs = yield* kernel.invoke(runsList, { kind: 'agent.external.claude-code', threadId, limit: 50 })

    return runs.filter(run => run.runId.startsWith('wake-'))
  })

const eventually = <A, E, R>(what: string, read: Effect.Effect<A, E, R>, until: (value: A) => boolean) =>
  read.pipe(
    Effect.repeat({ schedule: Schedule.spaced('50 millis'), until }),
    Effect.timeoutOrElse({ duration: '20 seconds', orElse: () => Effect.die(new Error(`never seen: ${what}`)) }),
  )

const countOf = (messages: ReadonlyArray<Message>, text: string) => textOf(messages).split(text).length - 1

/**
 * Starts a wake in the server that asks and answers once it is attached: only a line printed from then on is read by it as
 * new. Named here, since a wake the session's own watcher starts runs in whichever server gets to it first.
 */
const readBeside = (runId: string, input: ExternalTurnInput) =>
  Effect.gen(function* () {
    const kernel = yield* Kernel
    yield* Effect.forkScoped(kernel.invoke(runsStart, { kind: 'agent.external.claude-code', runId, input, threadId: input.threadId }))
    yield* eventually(`${runId} is attached to the session`, kernel.invoke(harnessProcesses, {}), running => running.some(each => each.runId === runId))
  })

/** The CLI sessions a home keeps, by the id of their keeper. */
const sessionsOf = (home: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const names = yield* fs.readDirectory(path.join(home, 'agent-runtimes', 'keepers'))

    return names.flatMap(name => (name.endsWith('.spool.jsonl') ? [name.replace(/\.spool\.jsonl$/, '')] : []))
  })

/** Ends every session a test left warm. */
const reapSessions = (home: string) =>
  Effect.flatMap(sessionsOf(home), ids =>
    Effect.forEach(
      ids,
      runId => Effect.flatMap(KeeperClient.find({ home, runId }), record => (Option.isSome(record) ? KeeperClient.reap(record.value) : Effect.void)),
      { discard: true },
    ),
  ).pipe(Effect.ignore)

/** Drives two background tasks of one warm session past a reader in each server, then runs `check` on the thread. */
const twoReaders = (check: (threadId: string) => Effect.Effect<void, unknown, Kernel>) =>
  Effect.gen(function* () {
    const dirs = yield* scratch
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const beside = (name: string) => path.join(path.dirname(dirs.home), name)
    const script = yield* path.fromFileUrl(new URL('./fixtures/fake-claude-warm.mjs', import.meta.url))
    const claude = beside('claude')
    yield* fs.writeFileString(
      claude,
      `#!/bin/sh\nexec env FAKE_WARM_REPORT_USAGE=1 FAKE_WARM_TASK_GATE='${beside('tasks')}' FAKE_WARM_REPORT_GATE='${beside('report')}' '${process.execPath}' '${script}' "$@"\n`,
    )
    yield* fs.chmod(claude, 0o755)
    const options = { ...dirs, mode: 'claude' as const, keepers: true, claudeBinary: claude, runtimeOptions: { claudeSessions: true } }
    const other = yield* secondServer
    yield* session(
      options,
      Effect.gen(function* () {
        const kernel = yield* Kernel
        const thread = yield* kernel.invoke(threadsCreate, { title: 'two readers' })
        yield* kernel.invoke(messagesSend, { thread: thread.id, parts: [{ _tag: 'Text', text: 'start BACKGROUND2 tasks' }] })
        const first = yield* kernel.invoke(agentRun, { threadId: thread.id, agent: 'claude-code', wait: true })
        const detail = yield* kernel.invoke(runsGet, { runId: first.runId })
        assert.strictEqual(detail.state, 'completed', detail.reason ?? '')
        const keeperId = (yield* sessionsOf(dirs.home))[0] ?? ''
        yield* Effect.addFinalizer(() => reapSessions(dirs.home))
        const printed = Option.getOrThrow(yield* KeeperClient.readSpool({ home: dirs.home, runId: keeperId })).lines.length
        const base = Schema.decodeUnknownSync(Schema.Record(Schema.String, Schema.Json))(detail.input)
        // Both armed one line before the session's own watcher, as the two readers of the incident were at two lines (3380 and 3392).
        const input = Schema.decodeUnknownSync(ExternalTurnInput)({ ...base, wake: { keeperId, after: printed - 1 } })
        const attached = yield* Deferred.make<void>()
        const done = yield* Deferred.make<void>()
        // It stays up to the end, as `notre daemon` does beside `notre serve`.
        const reader = yield* Effect.forkChild(
          other(
            options,
            Effect.gen(function* () {
              yield* readBeside('wake-other-server', input)
              yield* Deferred.succeed(attached, undefined)
              yield* Deferred.await(done)
            }).pipe(Effect.scoped),
          ),
        )
        yield* readBeside('wake-this-server', input)
        yield* Effect.raceFirst(Deferred.await(attached), Fiber.join(reader))
        yield* fs.writeFileString(beside('tasks'), '')
        yield* fs.writeFileString(beside('report'), '')
        yield* eventually('the first report is posted', messagesOf(thread.id), messages => countOf(messages, 'noted the background result') > 0)
        // A reader that ends arms the wake for the task still running before its run settles.
        yield* eventually('both readers of the first report ended', wakesOf(thread.id), runs => runs.every(run => run.state === 'completed'))
        yield* fs.writeFileString(beside('tasks-2'), '')
        yield* eventually('the second report is posted', messagesOf(thread.id), messages => countOf(messages, 'noted the second background result') > 0)
        const wakes = yield* eventually('every reader ended', wakesOf(thread.id), runs => runs.every(run => run.state === 'completed'))
        assert.isAtLeast(wakes.length, 2, 'both servers read the session')
        yield* Deferred.succeed(done, undefined)
        yield* Fiber.join(reader)

        yield* check(thread.id)
      }).pipe(Effect.scoped),
    )
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer))

/** Leases short enough for a case that waits for a killed server's to lapse. */
const shortLease = { lease: 1_500, heartbeat: 300, timerPollInterval: 300 }

/** A home whose fake CLI writes down each message it reads; a message with LATE is answered once `late` exists. */
const turnHome = Effect.gen(function* () {
  const dirs = yield* scratch
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const beside = (name: string) => path.join(path.dirname(dirs.home), name)
  const script = yield* path.fromFileUrl(new URL('./fixtures/fake-claude-warm.mjs', import.meta.url))
  const claude = beside('claude')
  yield* fs.writeFileString(
    claude,
    `#!/bin/sh\nexec env FAKE_WARM_INPUTS='${beside('inputs')}' FAKE_WARM_LATE_GATE='${beside('late')}' '${process.execPath}' '${script}' "$@"\n`,
  )
  yield* fs.chmod(claude, 0o755)
  yield* Effect.addFinalizer(() => reapSessions(dirs.home))
  const read = fs.readFileString(beside('inputs')).pipe(
    Effect.map(text => text.trim().split('\n')),
    Effect.orElseSucceed((): ReadonlyArray<string> => []),
  )

  return {
    dirs: { ...dirs, claudeBinary: claude },
    options: { ...dirs, mode: 'claude' as const, keepers: true, claudeBinary: claude, runtimeOptions: { claudeSessions: true } },
    read,
    answerLate: fs.writeFileString(beside('late'), ''),
  }
})

const serverEvent = Schema.decodeUnknownOption(Schema.fromJsonString(TurnServerEvent))

/** Another server of the home, in a process of its own (`turn-server.ts`), ready to take commands. */
const serverProcess = (options: typeof TurnServerOptions.Type) =>
  Effect.gen(function* () {
    const path = yield* Path.Path
    const worker = yield* path.fromFileUrl(new URL('./turn-server.ts', import.meta.url))
    const commands = yield* Queue.unbounded<string>()
    const events = yield* Queue.unbounded<typeof TurnServerEvent.Type>()
    const handle = yield* ChildProcess.make(process.execPath, ['--disable-warning=ExperimentalWarning', worker, JSON.stringify(options)], {
      stdin: { stream: Stream.encodeText(Stream.fromQueue(commands)) },
      stderr: 'inherit',
    })
    // Its log lines share stdout and are skipped.
    yield* handle.stdout.pipe(
      Stream.decodeText,
      Stream.splitLines,
      Stream.runForEach(line => Option.match(serverEvent(line), { onNone: () => Effect.void, onSome: event => Queue.offer(events, event) })),
      Effect.forkScoped,
    )
    const next = (type: (typeof TurnServerEvent.Type)['type']) =>
      Queue.take(events).pipe(
        Effect.repeat({ until: event => event.type === type }),
        Effect.timeoutOrElse({ duration: '30 seconds', orElse: () => Effect.die(new Error(`the other server never said: ${type}`)) }),
      )
    yield* next('ready')

    return {
      next,
      tell: (command: typeof TurnServerCommand.Type) => Queue.offer(commands, `${JSON.stringify(command)}\n`),
      /** SIGKILL: no finalizer runs, so what it held stays held. */
      kill: Effect.andThen(handle.kill({ killSignal: 'SIGKILL' }), Effect.ignore(handle.exitCode)),
    }
  })

const turnsOf = (threadId: string) =>
  Effect.flatMap(Effect.service(Kernel), kernel => kernel.invoke(runsList, { kind: 'agent.external.claude-code', threadId, limit: 50 }))

const ended = (runs: ReadonlyArray<{ readonly state: string }>) => runs.length > 0 && runs.every(run => run.state === 'completed' || run.state === 'failed')

const threadSaying = (text: string) =>
  Effect.gen(function* () {
    const kernel = yield* Kernel
    const thread = yield* kernel.invoke(threadsCreate, { title: 'two servers' })
    yield* kernel.invoke(messagesSend, { thread: thread.id, parts: [{ _tag: 'Text', text }] })

    return thread.id
  })

/** A new message on the thread gets a turn of its own, which completes. */
const nextMessageRuns = (threadId: string, before: number) =>
  Effect.gen(function* () {
    const kernel = yield* Kernel
    yield* kernel.invoke(messagesSend, { thread: threadId, parts: [{ _tag: 'Text', text: 'and now this' }] })
    const run = yield* kernel.invoke(agentRun, { threadId, agent: 'claude-code', wait: true })
    assert.deepStrictEqual([run.started, run.state], [true, 'completed'], 'the thread takes a new turn')
    assert.lengthOf(yield* turnsOf(threadId), before + 1)
  })

describe('one message two servers start a turn for', () => {
  it.live(
    'one turn runs: the message reaches the CLI once, its answer is stored once and its usage counted once',
    () =>
      Effect.gen(function* () {
        const home = yield* turnHome
        const here = yield* Deferred.make<void>()
        const go = yield* Deferred.make<void>()
        /** Holds this server's start until the other process is about to start one too. */
        const held = definePlugin({
          id: 'test-holds-start',
          version: '1.0.0',
          setup: Effect.succeed([
            contribute(runsStart).around({
              name: 'held',
              wrap: next => input =>
                input.kind === 'agent.external.claude-code'
                  ? Effect.andThen(Effect.andThen(Deferred.succeed(here, undefined), Deferred.await(go)), next(input))
                  : next(input),
            }),
          ]),
        })
        yield* session(
          { ...home.options, plugins: [held] },
          Effect.gen(function* () {
            const kernel = yield* Kernel
            const threadId = yield* threadSaying('hello once')
            const other = yield* serverProcess(home.dirs)
            const asked = yield* Effect.forkChild(kernel.invoke(agentRun, { threadId, agent: 'claude-code', wait: true }))
            yield* other.tell({ _tag: 'ask', threadId, wait: true, holdAt: 'start' })
            yield* Deferred.await(here)
            yield* other.next('held')
            // Both have read the thread with no turn on it, and neither has written one.
            yield* Deferred.succeed(go, undefined)
            yield* other.tell({ _tag: 'go' })
            const mine = yield* Fiber.join(asked)
            const theirs = yield* other.next('answer')
            const turns = yield* eventually('every turn ended', turnsOf(threadId), ended)
            assert.strictEqual(mine.runId, theirs.runId, 'both callers are answered with the one turn')
            assert.deepStrictEqual([mine.started, theirs.started].sort(), [false, true], 'one started it, the other joined it')
            assert.deepStrictEqual(
              turns.map(run => run.state),
              ['completed'],
            )
            assert.strictEqual(countOf(yield* messagesOf(threadId), 'echo: '), 1, 'the answer is stored once')
            const usage = yield* kernel.invoke(usageReport, { groupBy: 'thread' })
            const counted = usage.groups.find(group => group.key === threadId)
            // The fake CLI spends 5 output tokens on a turn.
            assert.deepStrictEqual([counted?.calls, counted?.outputTokens], [1, 5], 'the turn is counted once')
            assert.lengthOf(yield* home.read, 1, 'the CLI read the message once')
            yield* nextMessageRuns(threadId, 1)
          }).pipe(Effect.scoped),
        )
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
    // Two boots of the built-in plugins, one in a process of its own.
    60_000,
  )

  it.live(
    'a server killed after it wrote the turn down and before it drove it: the other runs that turn, and the thread takes the next',
    () =>
      Effect.gen(function* () {
        const home = yield* turnHome
        yield* session(
          { ...home.options, runs: shortLease },
          Effect.gen(function* () {
            const threadId = yield* threadSaying('hello from a server that dies')
            const other = yield* serverProcess(home.dirs)
            yield* other.tell({ _tag: 'ask', threadId, wait: false, holdAt: 'drive' })
            yield* other.next('held')
            yield* other.kill
            assert.deepStrictEqual(
              (yield* turnsOf(threadId)).map(run => run.state),
              ['queued'],
              'the turn is written down and nobody drives it',
            )
            const turns = yield* eventually('the other server ran the turn', turnsOf(threadId), ended)
            assert.deepStrictEqual(
              turns.map(run => run.state),
              ['completed'],
            )
            assert.strictEqual(countOf(yield* messagesOf(threadId), 'echo: '), 1, 'the message is answered once')
            assert.lengthOf(yield* home.read, 1, 'the CLI read the message once')
            yield* nextMessageRuns(threadId, 1)
          }).pipe(Effect.scoped),
        )
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
    // Two boots of the built-in plugins, one in a process of its own.
    60_000,
  )

  it.live(
    'a server killed in the middle of a turn: the other finishes it, and the thread takes the next',
    () =>
      Effect.gen(function* () {
        const home = yield* turnHome
        yield* session(
          { ...home.options, runs: shortLease },
          Effect.gen(function* () {
            const threadId = yield* threadSaying('a LATE answer')
            const other = yield* serverProcess({ ...home.dirs, runs: shortLease })
            yield* other.tell({ _tag: 'ask', threadId, wait: false })
            yield* eventually('the CLI read the message', home.read, lines => lines.length === 1)
            yield* other.kill
            assert.deepStrictEqual(
              (yield* turnsOf(threadId)).map(run => run.state),
              ['running'],
            )
            yield* home.answerLate
            const turns = yield* eventually('the other server finished the turn', turnsOf(threadId), ended)
            assert.deepStrictEqual(
              turns.map(run => run.state),
              ['completed'],
            )
            assert.strictEqual(countOf(yield* messagesOf(threadId), 'echo: '), 1, 'the message is answered once')
            assert.lengthOf(yield* home.read, 1, 'the CLI read the message once')
            yield* nextMessageRuns(threadId, 1)
          }).pipe(Effect.scoped),
        )
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
    // Two boots of the built-in plugins, one in a process of its own.
    60_000,
  )
})

describe('one line of a session read by two servers', () => {
  it.live(
    'two background tasks report to a reader in each server: every line and answer is stored once',
    () =>
      twoReaders(threadId =>
        Effect.gen(function* () {
          const messages = yield* messagesOf(threadId)
          assert.strictEqual(countOf(messages, 'noted the background result'), 1)
          assert.strictEqual(countOf(messages, 'noted the second background result'), 1)
          const positions = messages.flatMap(message => {
            const at = /:(?:retry:)?(\d+\.\d+\/.+)$/.exec(message.correlationId)?.[1]
            return at === undefined ? [] : [`${at} ${message.parts.map(part => (part._tag === 'Extension' ? part.kind : part._tag)).join()}`]
          })
          assert.deepStrictEqual(positions, [...new Set(positions)], 'each position of the session is stored once')
        }),
      ),
    // Two boots of the built-in plugins, the second with its modules loaded again.
    60_000,
  )

  it.live(
    'a report that names what it spent since the last one is counted once, whichever server read it',
    () =>
      twoReaders(threadId =>
        Effect.gen(function* () {
          const kernel = yield* Kernel
          const usage = yield* kernel.invoke(usageReport, { groupBy: 'thread' })
          const counted = usage.groups.find(group => group.key === threadId)
          // The fake CLI spends 5 output tokens on the turn and on each report.
          assert.deepStrictEqual([counted?.calls, counted?.outputTokens], [3, 15], 'the turn and the two reports are each counted once')
        }),
      ),
    // Two boots of the built-in plugins, the second with its modules loaded again.
    60_000,
  )
})
