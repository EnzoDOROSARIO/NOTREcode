/**
 * Test worker (G3): `argv[2]` is a home, `argv[3]` a workspace. It boots the agent loop on that home, prints the thread
 * id, starts one `gatedTurn` and prints each progress delivery's `cursor` and tag as it arrives. The turn then parks on
 * `fixture.wait`, which never returns: it prints `paused` and holds. The system test SIGKILLs it there, and a fresh
 * process reads from the same home what this process published (`plans/05-execution-durability.md`).
 */
import * as NodeRuntime from '@effect/platform-node/NodeRuntime'
import * as NodeServices from '@effect/platform-node/NodeServices'
import { Kernel } from '@notrecode/kernel/kernel-service'
import { messagesSend, threadsCreate } from '@notrecode/threads/contracts'
import { Console, Deferred, Effect, Logger, Stream } from 'effect'
import { agentEvents, agentRun, isAgentProgress } from '../src/index.ts'
import { fixtureTools, gatedTurn, session } from './harness.ts'

const [home, workspace] = process.argv.slice(2)
if (home === undefined || workspace === undefined) throw new Error('attach-worker needs a home and a workspace')

/** The lines this process prints: the thread it made, each delivery it streamed, and the pause the test kills it at. */
type Line =
  | { readonly type: 'thread'; readonly thread: string }
  | { readonly type: 'delivery'; readonly cursor: number; readonly tag: string }
  | { readonly type: 'paused' }

const report = (line: Line) => Console.log(JSON.stringify(line))

const program = Effect.gen(function* () {
  const gates = { reached: yield* Deferred.make<void>(), release: yield* Deferred.make<void>() }
  yield* session(
    { ...gatedTurn, home, workspace, plugins: [fixtureTools(gates)] },
    Effect.gen(function* () {
      const kernel = yield* Kernel
      const thread = yield* kernel.invoke(threadsCreate, { title: 'attach' })
      yield* kernel.invoke(messagesSend, { thread: thread.id, parts: [{ _tag: 'Text', text: 'Call the gate, then answer.' }] })
      yield* report({ type: 'thread', thread: thread.id })
      const subscribed = yield* Deferred.make<void>()
      const paused = yield* Deferred.make<void>()
      // Same order as the CLI's turn: subscribe, then start, so nothing published before the run is missed here either.
      yield* kernel.stream(agentEvents, { threadId: thread.id }).pipe(
        Stream.filter(isAgentProgress),
        Stream.tap(delivery => report({ type: 'delivery', cursor: delivery.cursor, tag: delivery.event._tag })),
        Stream.tap(delivery => (delivery.event._tag === 'ToolCalled' ? Deferred.succeed(paused, undefined) : Effect.void)),
        Stream.onStart(Deferred.succeed(subscribed, undefined)),
        Stream.runDrain,
        Effect.forkChild({ startImmediately: true }),
      )
      yield* Deferred.await(subscribed)
      yield* kernel.invoke(agentRun, { threadId: thread.id, wait: false })
      yield* Deferred.await(paused)
      yield* report({ type: 'paused' })
      // Hold the process open: the test kills it here, with the tool call still in flight.
      yield* Effect.never
    }),
  )
})

// The test decodes every stdout line, so what the plugins log goes to stderr.
program.pipe(Effect.provideService(Logger.LogToStderr, true), Effect.provide(NodeServices.layer), NodeRuntime.runMain)
