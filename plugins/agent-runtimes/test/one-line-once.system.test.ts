import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it, vi } from '@effect/vitest'
import { agentRun } from '@notrecode/agent-loop'
import { Kernel } from '@notrecode/kernel/kernel-service'
import { runsGet, runsList, runsStart } from '@notrecode/runs'
import { harnessProcesses } from '@notrecode/agent-runtime-contracts/harness-processes'
import { ExternalTurnInput } from '@notrecode/agent-runtime-contracts/turn'
import { usageReport } from '@notrecode/runtime-contracts/usage'
import { messagesSend, threadsCreate, type Message } from '@notrecode/threads/contracts'
import { Deferred, Effect, Fiber, FileSystem, Option, Path, Schedule, Schema } from 'effect'
import { KeeperClient } from '../src/keeper/client.ts'
import { firstBootInSetup, messagesOf, scratch, session, textOf } from './harness.ts'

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
        const names = yield* fs.readDirectory(path.join(dirs.home, 'agent-runtimes', 'keepers'))
        const keeperId = (names.find(name => name.endsWith('.spool.jsonl')) ?? '').replace(/\.spool\.jsonl$/, '')
        yield* Effect.addFinalizer(() =>
          Effect.flatMap(KeeperClient.find({ home: dirs.home, runId: keeperId }), record =>
            Option.isSome(record) ? KeeperClient.reap(record.value) : Effect.void,
          ).pipe(Effect.ignore),
        )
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
