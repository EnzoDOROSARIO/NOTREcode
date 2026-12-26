import * as NodeServices from '@effect/platform-node/NodeServices'
import * as NodeSocket from '@effect/platform-node/NodeSocket'
import { assert, describe, it } from '@effect/vitest'
import { Kernel } from '@notrecode/kernel/kernel-service'
import { messagesSend, threadsCreate } from '@notrecode/threads/contracts'
import { connect } from '@notrecode/transport/client'
import { type Authenticated, layerStaticTokens, serve } from '@notrecode/transport'
import { Deferred, Effect, Fiber, Queue, Stream } from 'effect'
import { type AgentDelivery, agentEvents, agentRun, isAgentProgress } from '../src/index.ts'
import { fixtureTools, gatedTurn, scratch, session } from './harness.ts'

/**
 * A browser that renders every reasoning delta reads `agent.events` slower than a fast model writes it. The transport
 * shares that stream between watchers and drops one that falls further behind than it buffers; the dropped watcher has
 * to come back after the last delivery it got, never end on an error (the owner's red line, 2026-12-06) and never wait
 * for the step to end before it sees the step (the owner's "Thinking" for minutes, then a burst of rows).
 */

const owner: Authenticated = { participant: { id: 'owner', kind: 'human' }, scope: {}, owner: true }

const deltas = Array.from({ length: 120 }, (_, index) => `thought ${index} `)

/** The session's kernel behind a socket server, and a watcher of `threadId` that reads nothing until `open` resolves. */
const slowWatcher = (options: { readonly threadId: string; readonly open: Deferred.Deferred<void> }) =>
  Effect.gen(function* () {
    const kernel = yield* Kernel
    // Small buffers on both sides: the watcher lags after a few dozen elements instead of hundreds.
    const server = yield* serve({ expose: ['agent.events'], port: 0, streamBuffer: 4 }).pipe(
      Effect.provideService(Kernel, kernel),
      Effect.provide(layerStaticTokens(new Map([['owner-token', owner]]))),
    )
    const client = yield* connect(server.wsUrl, { token: 'owner-token', streamWindow: 2 })
    const received = yield* Queue.unbounded<AgentDelivery>()
    const watching = yield* client.stream(agentEvents, { threadId: options.threadId, after: 0 }).pipe(
      Stream.filter(isAgentProgress),
      Stream.mapEffect(delivery => Effect.as(Deferred.await(options.open), delivery)),
      Stream.runForEach(delivery => Queue.offer(received, delivery)),
      Effect.forkChild({ startImmediately: true }),
    )

    return { received, watching }
  })

/** Deliveries until one carries `tag` (included), or the watcher's own failure if it ends first. */
const until = (watcher: Effect.Success<ReturnType<typeof slowWatcher>>, tag: string) =>
  Effect.gen(function* () {
    const collected: Array<AgentDelivery> = []
    while (true) {
      const next = yield* Effect.raceFirst(
        Queue.take(watcher.received),
        Effect.flatMap(Fiber.join(watcher.watching), () => Effect.die(`the watcher ended before ${tag}`)),
      )
      collected.push(next)
      if (next.event._tag === tag) return collected
    }
  })

const startThread = (text: string) =>
  Effect.gen(function* () {
    const kernel = yield* Kernel
    const thread = yield* kernel.invoke(threadsCreate, { title: 'lag' })
    yield* kernel.invoke(messagesSend, { thread: thread.id, parts: [{ _tag: 'Text', text }] })

    return thread.id
  })

const reasoningOf = (deliveries: ReadonlyArray<AgentDelivery>) =>
  deliveries.flatMap(delivery => (delivery.event._tag === 'ReasoningDelta' ? [delivery.event.delta] : []))

/** The server and the client live as long as the session's work: closing it closes them. */
const withSockets = <A, E, R>(work: Effect.Effect<A, E, R>) => work.pipe(Effect.scoped, Effect.provide(NodeSocket.layerWebSocketConstructor))

describe('a slow agent.events watcher over the transport', () => {
  it.live(
    'falls behind a fast turn and still receives every delta once, in order, with no error',
    () =>
      Effect.gen(function* () {
        const dirs = yield* scratch
        yield* session(
          { ...gatedTurn, turns: [{ reasoning: deltas, text: ['done'] }], home: dirs.home, workspace: dirs.workspace },
          Effect.gen(function* () {
            const kernel = yield* Kernel
            const threadId = yield* startThread('Think out loud.')
            const open = yield* Deferred.make<void>()
            const watcher = yield* slowWatcher({ threadId, open })
            // The watcher reads nothing until the whole turn was published: it is as far behind as a watcher can be.
            yield* kernel.invoke(agentRun, { threadId, wait: true })
            yield* Deferred.succeed(open, undefined)
            const deliveries = yield* until(watcher, 'TurnFinished')
            assert.deepStrictEqual(reasoningOf(deliveries), deltas, 'every delta arrives once, in the order the model wrote it')
            const cursors = deliveries.map(delivery => delivery.cursor)
            assert.deepStrictEqual(
              cursors,
              [...cursors].sort((left, right) => left - right),
              'the resume keeps cursor order',
            )
            assert.strictEqual(new Set(cursors).size, cursors.length, 'nothing is delivered twice across a resume')
          }).pipe(withSockets),
        )
      }).pipe(Effect.provide(NodeServices.layer)),
    // A whole runtime on a SQLite home plus a socket server: its boot alone takes several seconds on a loaded machine.
    30_000,
  )

  it.live(
    'sees the reasoning and the running tool call while the step is still running, after falling behind',
    () =>
      Effect.gen(function* () {
        const dirs = yield* scratch
        const gates = { reached: yield* Deferred.make<void>(), release: yield* Deferred.make<void>() }
        const turns = [{ reasoning: deltas, toolCalls: [{ name: 'fixture_wait', params: {} }] }, { text: ['after the gate'] }]
        yield* session(
          { ...gatedTurn, turns, home: dirs.home, workspace: dirs.workspace, plugins: [fixtureTools(gates)] },
          Effect.gen(function* () {
            const kernel = yield* Kernel
            const threadId = yield* startThread('Think, then call the gate.')
            const open = yield* Deferred.make<void>()
            const watcher = yield* slowWatcher({ threadId, open })
            yield* kernel.invoke(agentRun, { threadId, wait: false })
            // The tool is running and holds the step open: everything before it was published while nobody read.
            yield* Deferred.await(gates.reached)
            yield* Deferred.succeed(open, undefined)
            const midStep = yield* until(watcher, 'ToolCalled')
            assert.deepStrictEqual(reasoningOf(midStep), deltas, 'the reasoning reached the watcher while its tool call still runs')
            assert.isFalse(
              midStep.some(delivery => delivery.event._tag === 'ToolFinished'),
              'the call is still running: nothing waited for it to end',
            )
            yield* Deferred.succeed(gates.release, undefined)
            const rest = yield* until(watcher, 'TurnFinished')
            assert.deepStrictEqual(rest.at(-1)?.event._tag, 'TurnFinished')
          }).pipe(withSockets),
        )
      }).pipe(Effect.provide(NodeServices.layer)),
    30_000,
  )
})
