import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { Kernel } from '@notrecode/kernel/kernel-service'
import { runsList } from '@notrecode/runs/contracts'
import { ChildProcess } from 'effect/process'
import { Deferred, Effect, FileSystem, Path, Schema, Stream } from 'effect'
import { type AgentDelivery, agentEvents, isAgentProgress } from '../src/index.ts'
import { fixtureTools, gatedTurn, scratch, session } from './harness.ts'

/**
 * G3's process half (`plans/05-execution-durability.md`): a turn's progress outlives the process that streamed it. One
 * real OS process starts a turn and is SIGKILLed while its tool call is in flight; a fresh process on the same home
 * attaches from its own cursor and reads exactly what the dead process published — once each, in cursor order — and
 * gets the tail of that log when it resumes after a cursor it already had.
 */

const WorkerLine = Schema.Union([
  Schema.Struct({ type: Schema.Literal('thread'), thread: Schema.String }),
  Schema.Struct({ type: Schema.Literal('delivery'), cursor: Schema.Number, tag: Schema.String }),
  Schema.Struct({ type: Schema.Literal('paused') }),
])
type WorkerLine = typeof WorkerLine.Type
const decodeLine = Schema.decodeUnknownEffect(Schema.fromJsonString(WorkerLine))

/** What the worker reports, line by line, before it is killed: the thread it made and the deliveries it streamed. */
interface ReportedWhileRunning {
  thread?: string
  paused: boolean
  readonly deliveries: Array<{ readonly cursor: number; readonly tag: string }>
}

interface Reported {
  readonly thread: string
  readonly deliveries: ReadonlyArray<{ readonly cursor: number; readonly tag: string }>
}

/**
 * The killed process: its thread id and the deliveries it reported before the kill, in the order it saw them. Its stdout
 * ends after the kill, so the stream below is the sync point — no sleep, no poll.
 */
const runAndKill = (home: string, workspace: string) =>
  Effect.gen(function* () {
    const path = yield* Path.Path
    const worker = yield* path.fromFileUrl(new URL('attach-worker.ts', import.meta.url))
    const handle = yield* ChildProcess.make(process.execPath, ['--disable-warning=ExperimentalWarning', worker, home, workspace], { stderr: 'inherit' })
    const state: ReportedWhileRunning = { paused: false, deliveries: [] }
    yield* handle.stdout.pipe(
      Stream.decodeText,
      Stream.splitLines,
      Stream.filter(line => line.trim().length > 0),
      Stream.mapEffect(line => decodeLine(line)),
      Stream.runForEach((line: WorkerLine) =>
        Effect.gen(function* () {
          if (line.type === 'thread') state.thread = line.thread
          // The step's own end can follow the pause before the kill lands, so only what came before the pause is counted.
          if (line.type === 'delivery' && !state.paused) state.deliveries.push({ cursor: line.cursor, tag: line.tag })
          // The turn has streamed its text and hung on its tool call: kill the driver here, mid-turn.
          if (line.type === 'paused') {
            state.paused = true
            yield* handle.kill({ killSignal: 'SIGKILL' })
          }
        }),
      ),
    )
    const exit = yield* Effect.result(handle.exitCode)
    const thread = state.thread
    if (thread === undefined) return yield* Effect.die('the worker never reported its thread')

    assert.isTrue(exit._tag === 'Failure' && String(exit.failure.cause).includes("signal: 'SIGKILL'"), 'the worker died by SIGKILL')
    return { thread, deliveries: state.deliveries } satisfies Reported
  })

/** The progress of `thread` as a fresh process on the same home reads it, from `after`. */
const read = (thread: string, after: number, count: number) =>
  Effect.gen(function* () {
    const kernel = yield* Kernel
    const deliveries = yield* kernel
      .stream(agentEvents, { threadId: thread, after })
      .pipe(Stream.filter(isAgentProgress), Stream.take(count), Stream.runCollect)

    return [...deliveries]
  })

const described = (deliveries: ReadonlyArray<AgentDelivery>) => deliveries.map(delivery => ({ cursor: delivery.cursor, tag: delivery.event._tag }))

describe('a turn whose process is killed', () => {
  // Two runtimes on one SQLite home, one of them a Node process booting from source: above the 2 s default.
  it.live(
    'a fresh process finds the turn still running and attaches from its cursor to exactly what the dead process published',
    () =>
      Effect.gen(function* () {
        const dirs = yield* scratch
        const fs = yield* FileSystem.FileSystem
        const path = yield* Path.Path
        yield* fs.makeDirectory(dirs.home, { recursive: true })
        yield* fs.writeFileString(path.join(dirs.home, 'config.json'), JSON.stringify({ events: { backend: 'sqlite', pollIntervalMs: 10 } }))

        const killed = yield* runAndKill(dirs.home, dirs.workspace)
        // What that process streamed before it died: the step, the line before the tool, and the tool call.
        assert.deepStrictEqual(
          killed.deliveries.map(delivery => delivery.tag),
          ['StepStarted', 'TextDelta', 'ToolCalled'],
        )

        yield* session(
          {
            ...gatedTurn,
            home: dirs.home,
            workspace: dirs.workspace,
            plugins: [fixtureTools({ reached: yield* Deferred.make<void>(), release: yield* Deferred.make<void>() })],
          },
          Effect.gen(function* () {
            const kernel = yield* Kernel
            // The turn outlived the process that drove it: its journal says so, and nothing took it over.
            const active = yield* kernel.invoke(runsList, {
              kind: 'agent.turn',
              threadId: killed.thread,
              states: ['running', 'waitingApproval', 'waiting'],
              limit: 1,
            })
            assert.strictEqual(active.length, 1, 'the turn is still on the thread, in a running state')
            assert.strictEqual(active[0]?.threadId, killed.thread)

            // A client that attaches from the beginning of the durable log gets the dead process's own sequence: the
            // same events, at the same cursors, once each — no gap where the process exited, no repeat.
            const replayed = yield* read(killed.thread, 0, killed.deliveries.length)
            assert.deepStrictEqual(described(replayed), killed.deliveries)
            const cursors = replayed.map(delivery => delivery.cursor)
            assert.deepStrictEqual(
              cursors,
              [...cursors].sort((left, right) => left - right),
              'delivered in cursor order',
            )
            assert.strictEqual(new Set(cursors).size, cursors.length, 'and never the same event twice')
            assert.deepStrictEqual(
              replayed.flatMap(delivery => (delivery.event._tag === 'TextDelta' ? [delivery.event.delta] : [])).join(''),
              'before the gate ',
              'the text the dead process streamed is still there to resume from',
            )

            // A client that already had the second line resumes after it and gets the rest of that log, nothing before.
            const resumed = yield* read(killed.thread, killed.deliveries[1]!.cursor, killed.deliveries.length - 2)
            assert.deepStrictEqual(described(resumed), killed.deliveries.slice(2))
            assert.isTrue(
              resumed.every(delivery => delivery.cursor > killed.deliveries[1]!.cursor),
              'a resume sends nothing at or before its cursor',
            )
          }),
        )
      }).pipe(Effect.provide(NodeServices.layer)),
    // The worker boots Node, the kernel and SQLite from source; the second runtime boots again in this process.
    30_000,
  )
})
