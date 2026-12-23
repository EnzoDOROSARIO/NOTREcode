import * as NodeServices from '@effect/platform-node/NodeServices'
import * as NodeSocket from '@effect/platform-node/NodeSocket'
import { assert, describe, it } from '@effect/vitest'
import { Kernel } from '@notrecode/kernel/kernel-service'
import { runsList } from '@notrecode/runs'
import { messagesSend, messagesWatch, threadsCreate } from '@notrecode/threads/contracts'
import { openThread, type ThreadViewMessage, type ThreadViewModel, ThreadViewPart } from '@notrecode/threads/web/thread-view-part'
import { type Authenticated, layerStaticTokens, serve } from '@notrecode/transport'
import { connect, type TransportClient } from '@notrecode/transport/client'
import { agentReads } from '@notrecode/web-plugin/agent-reads'
import { KernelClient } from '@notrecode/web-plugin/client'
import { Effect, Fiber, FileSystem, Path, Queue, Ref, Schedule, Scope, Stream } from 'effect'
import { agentEvents, type AgentEventsOutput, agentRun } from '../src/contracts.ts'
import { agentReading } from '@notrecode/web-plugin/agent-reads'
import { scratch, session, type SessionOptions } from './harness.ts'

/**
 * A page stays open while its server restarts with an in-process event bus, whose offsets begin again at 1. The page
 * comes back with the offset it had: the new log has not reached it, so the page used to wait in silence while turns ran.
 */

const owner: Authenticated = { participant: { id: 'owner', kind: 'human' }, scope: {}, owner: true }

const serveOn = (port: number) =>
  Effect.gen(function* () {
    const kernel = yield* Kernel

    return yield* serve({ expose: [agentEvents.id, messagesWatch.id, runsList.id], port }).pipe(
      Effect.provideService(Kernel, kernel),
      Effect.provide(layerStaticTokens(new Map([['owner-token', owner]]))),
    )
  })

/** A tab's connection, alive across the restart; it dials again only when told to, once the new server has events. */
const tab = (wsUrl: string) =>
  connect(wsUrl, { token: 'owner-token', reconnect: Schedule.spaced('1 hour') }).pipe(Effect.provide(NodeSocket.layerWebSocketConstructor))

const say = (threadId: string, text: string) =>
  Effect.gen(function* () {
    const kernel = yield* Kernel
    yield* kernel.invoke(messagesSend, { thread: threadId, parts: [{ _tag: 'Text', text }] })

    return yield* kernel.invoke(agentRun, { threadId, agent: 'careful', wait: true })
  })

/**
 * The thread page on `client`: its own model and subscriptions. A key that changes closes its stream and what that
 * stream had queued is dropped, as the UI root does.
 */
const openPage = (options: { readonly client: TransportClient; readonly threadId: string }) =>
  Effect.gen(function* () {
    const scope = yield* Effect.scope
    const inbox = yield* Queue.unbounded<{ readonly key: string; readonly message: ThreadViewMessage }>()
    const running = new Map<string, Fiber.Fiber<void, unknown>>()
    const model = yield* Ref.make<ThreadViewModel>(openThread(ThreadViewPart.init().model, options.threadId, 'Restart', undefined))
    const watched = ['agent', 'messages', 'lastRun']
    const follow = Effect.gen(function* () {
      const wanted = ThreadViewPart.subscriptions(yield* Ref.get(model), message => message).filter(each => watched.includes(each.key.split(':')[0] ?? ''))
      for (const [key, fiber] of running) {
        if (wanted.some(each => each.key === key)) continue
        running.delete(key)
        yield* Fiber.interrupt(fiber)
      }
      for (const { key, stream } of wanted) {
        if (running.has(key)) continue
        const fiber = yield* stream.pipe(
          Stream.runForEach(message => Queue.offer(inbox, { key, message })),
          Effect.provideService(KernelClient, KernelClient.of(options.client)),
          Effect.forkIn(scope),
        )
        running.set(key, fiber)
      }
    })
    yield* follow

    /** Reads what arrives until the page looks as asked, and answers the tags read on the way. */
    const until = (label: string, done: (model: ThreadViewModel) => boolean) => {
      const tags: Array<string> = []

      return Effect.gen(function* () {
        while (!done(yield* Ref.get(model))) {
          const { key, message } = yield* Queue.take(inbox)
          if (!running.has(key)) continue
          tags.push(message._tag === 'ReceivedAgentEvent' ? message.event._tag : message._tag)
          yield* Ref.update(model, current => ThreadViewPart.update(current, message).model)
          yield* follow
        }

        return tags
      }).pipe(Effect.timeoutOrElse({ duration: '8 seconds', orElse: () => Effect.die(`the page never showed ${label}; it read ${tags.join(', ')}`) }))
    }

    return { model: Ref.get(model), until }
  })

const textsOf = (model: ThreadViewModel) => model.messages.flatMap(message => message.parts.flatMap(part => (part._tag === 'Text' ? [part.text] : [])))

describe('a page open while the server’s event log begins again', () => {
  it.live(
    'reads the thread again and follows the turn that runs on the new server, in every open tab',
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem
        const path = yield* Path.Path
        const dirs = yield* scratch
        yield* fs.writeFileString(path.join(dirs.home, 'config.json'), JSON.stringify({ sharing: true, events: { backend: 'in-process' } }))
        const base = {
          home: dirs.home,
          workspace: dirs.workspace,
          agentLoop: { agents: [{ id: 'careful', model: 'scripted/default', approvalMode: 'ask' as const }] },
        } satisfies Omit<SessionOptions, 'turns'>
        const page = yield* Effect.scope
        const before = agentReads.of()
        yield* Effect.acquireRelease(
          Effect.sync(() =>
            agentReads.provide({
              ...before,
              events: (client, input) =>
                client.stream(agentEvents, input).pipe(
                  Stream.map(agentReading),
                  Stream.filter(reading => reading !== undefined),
                ),
            }),
          ),
          () => Effect.sync(() => agentReads.provide(before)),
        )

        const old = yield* session(
          { ...base, turns: [{ text: Array.from({ length: 200 }, (_, index) => `word ${index} `) }] },
          Effect.scoped(
            Effect.gen(function* () {
              const kernel = yield* Kernel
              const thread = yield* kernel.invoke(threadsCreate, { title: 'Restart' })
              const server = yield* serveOn(0)
              const [first, second] = yield* Effect.all([tab(server.wsUrl), tab(server.wsUrl)]).pipe(Scope.provide(page))
              const view = yield* openPage({ client: first, threadId: thread.id }).pipe(Scope.provide(page))
              const outputs = yield* Queue.unbounded<AgentEventsOutput>()
              yield* second.stream(agentEvents, { threadId: thread.id }).pipe(
                Stream.runForEach(output => Queue.offer(outputs, output)),
                Effect.forkIn(page),
              )
              yield* view.until('the empty thread', model => model.snapshotted)
              yield* say(thread.id, 'before the restart')
              yield* view.until('the first answer', model => textsOf(model).some(text => text.includes('word 199')) && !model.busy)
              const seen = yield* Stream.fromQueue(outputs).pipe(
                Stream.takeUntil(output => output._tag === 'Delivery' && output.event._tag === 'TurnFinished'),
                Stream.runCollect,
                Effect.timeout('8 seconds'),
              )
              const last = seen.at(-1)

              return {
                threadId: thread.id,
                port: Number(new URL(server.url).port),
                first,
                second,
                view,
                outputs,
                cursor: last?._tag === 'Delivery' ? last.cursor : 0,
              }
            }),
          ),
        )

        yield* session(
          { ...base, turns: [{ toolCalls: [{ name: 'fs_write', params: { path: 'a.txt', content: 'one' } }] }, { text: ['done'] }] },
          Effect.scoped(
            Effect.gen(function* () {
              // The turn asks for approval, which is said once, before any tab is back.
              const run = yield* say(old.threadId, 'after the restart')
              assert.strictEqual(run.state, 'waitingApproval')
              yield* serveOn(old.port)

              yield* old.first.retryNow
              const tags = yield* old.view.until(
                'the approval of the new turn',
                model =>
                  model.runId === run.runId &&
                  model.busy &&
                  model.approvalCallId !== '' &&
                  model.later === null &&
                  textsOf(model).includes('after the restart'),
              )
              assert.include(tags, 'RestartedAgentEvents')
              const drawn = yield* old.view.model
              assert.isNotEmpty(Object.keys(drawn.toolStatus), 'the waiting tool row shows its state')
              assert.include(textsOf(drawn), 'before the restart', 'the messages were read from the start, not after the old page')

              // The second tab comes back with the same offset while the first one's stream is open.
              yield* old.second.retryNow
              const [notice, ...events] = yield* Stream.fromQueue(old.outputs).pipe(
                Stream.takeUntil(output => output._tag === 'Delivery' && output.event._tag === 'ApprovalNeeded'),
                Stream.runCollect,
                Effect.timeout('8 seconds'),
              )
              assert.deepInclude(notice, { _tag: 'Lagged', restarted: true })
              const cursors = events.flatMap(output => (output._tag === 'Delivery' ? [output.cursor] : []))
              assert.isBelow(Math.max(...cursors), old.cursor, 'the new log had not reached the old offset')
            }),
          ),
        )
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
    // Two whole runtimes on one home plus their socket servers: the boots alone take several seconds on a loaded machine.
    40_000,
  )
})
