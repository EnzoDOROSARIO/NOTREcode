import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { Kernel } from '@maocode/kernel'
import type { ModelMessage, ModelRequest } from '@maocode/models/contracts'
import { type RunEventBody, runsWatch, type RunState } from '@maocode/runs'
import { type Message, messagesList, messagesSend, threadsCreate } from '@maocode/threads/contracts'
import { Deferred, Effect, Fiber, Option, type Scope, Stream } from 'effect'
import { type AgentEvent, agentEvents, agentRun, agentSteer } from '../src/index.ts'
import { fixtureTools, modelHold, scratch, session } from './harness.ts'

const model = 'scripted/default'

const startThread = (text: string) =>
  Effect.gen(function* () {
    const kernel = yield* Kernel
    const thread = yield* kernel.invoke(threadsCreate, { title: 'steering' })
    yield* kernel.invoke(messagesSend, { thread: thread.id, parts: [{ _tag: 'Text', text }] })
    return thread.id
  })

const messagesOf = (threadId: string) =>
  Effect.flatMap(Effect.service(Kernel), kernel => Effect.map(kernel.invoke(messagesList, { thread: threadId, limit: 500 }), page => page.messages))

const settledStates: ReadonlyArray<RunState> = ['completed', 'failed', 'cancelled', 'waitingApproval', 'paused']

const settled = (runId: string) =>
  Effect.gen(function* () {
    const kernel = yield* Kernel
    const event = yield* kernel.stream(runsWatch, { runId }).pipe(
      Stream.map(entry => entry.event),
      Stream.filter((event): event is Extract<RunEventBody, { _tag: 'Lifecycle' }> => event._tag === 'Lifecycle' && settledStates.includes(event.state)),
      Stream.runHead,
    )
    return Option.getOrThrow(event)
  })

/** The delivery states of steering messages, as `agent.events` reports them, until `count` arrived. */
const steerEvents = (threadId: string, count: number) =>
  Effect.gen(function* () {
    const kernel = yield* Kernel
    return yield* Effect.forkChild(
      kernel.stream(agentEvents, { threadId }).pipe(
        Stream.filter((event): event is Extract<AgentEvent, { _tag: 'SteerDelivery' }> => event._tag === 'SteerDelivery'),
        Stream.take(count),
        Stream.runCollect,
        Effect.map(collected => collected.map(event => `${event.mode}:${event.state}`)),
      ),
      { startImmediately: true },
    )
  })

const texts = (messages: ReadonlyArray<Message>) =>
  messages.flatMap(message => message.parts.flatMap(part => (part._tag === 'Text' ? [`${message.author.kind}:${part.text}`] : [])))

const roles = (request: ModelRequest | undefined) => request?.messages.map(message => message.role) ?? []

const toolOutputs = (request: ModelRequest | undefined) =>
  (request?.messages ?? []).flatMap((message: ModelMessage) => (message.role === 'tool' ? message.content.map(part => JSON.stringify(part.result)) : []))

const live = <A, E>(name: string, test: () => Effect.Effect<A, E, NodeServices.NodeServices | Scope.Scope>) =>
  it.live(name, () => Effect.scoped(Effect.provide(test(), NodeServices.layer)))

describe.concurrent('steering', () => {
  live('`now` cuts the model call in flight, keeps its partial text and starts the next step with the message', () =>
    Effect.gen(function* () {
      const dirs = yield* scratch
      const reached = yield* Deferred.make<void>()
      const seen: Array<ModelRequest> = []
      yield* session(
        {
          home: dirs.home,
          workspace: dirs.workspace,
          agentLoop: { defaultModel: model },
          plugins: [modelHold({ holdOnCall: 1, reached })],
          turns: [
            { text: ['writing the long version'] },
            request => {
              seen.push(request)
              return { text: ['short version, as asked'] }
            },
          ],
        },
        Effect.gen(function* () {
          const kernel = yield* Kernel
          const threadId = yield* startThread('explain the build')
          const events = yield* steerEvents(threadId, 3)
          const run = yield* kernel.invoke(agentRun, { threadId })
          yield* Deferred.await(reached)
          const steer = yield* kernel.invoke(agentSteer, { runId: run.runId, text: 'keep it short', mode: 'now' })
          assert.deepInclude(steer, { runId: run.runId, delivered: 'next-step', mode: 'now' })

          assert.strictEqual((yield* settled(run.runId)).state, 'completed', 'the turn goes on: a steer is not an interrupt')
          assert.deepStrictEqual(yield* Fiber.join(events), ['now:queued', 'now:delivered', 'now:applied'])
          // Stored in seq order (the cut step posts its partial text after the steer); the prompt orders it after the step.
          assert.deepStrictEqual(texts(yield* messagesOf(threadId)), [
            'human:explain the build',
            'human:keep it short',
            'agent:writing the long version',
            'agent:short version, as asked',
          ])
          assert.deepStrictEqual(seen[0]?.messages.at(-1), { role: 'user', content: 'keep it short' })
          assert.deepStrictEqual(roles(seen[0]), ['user', 'assistant', 'user'])
        }),
      )
    }),
  )

  live('`now` cancels an interruptible tool in flight and skips the calls the step had not started', () =>
    Effect.gen(function* () {
      const dirs = yield* scratch
      const reached = yield* Deferred.make<void>()
      const release = yield* Deferred.make<void>()
      const seen: Array<ModelRequest> = []
      yield* session(
        {
          home: dirs.home,
          workspace: dirs.workspace,
          agentLoop: { toolConcurrency: 1, agents: [{ id: 'default', model, tools: ['fixture.wait'] }] },
          plugins: [fixtureTools({ reached, release })],
          turns: [
            {
              toolCalls: [
                { name: 'fixture_wait', params: {} },
                { name: 'fixture_wait', params: {} },
              ],
            },
            request => {
              seen.push(request)
              return { text: ['stopped waiting'] }
            },
          ],
        },
        Effect.gen(function* () {
          const kernel = yield* Kernel
          const threadId = yield* startThread('wait twice')
          const run = yield* kernel.invoke(agentRun, { threadId })
          yield* Deferred.await(reached)
          // `release` is never completed: only the steer can end the wait.
          yield* kernel.invoke(agentSteer, { runId: run.runId, text: 'stop waiting', mode: 'now' })
          assert.strictEqual((yield* settled(run.runId)).state, 'completed')
          assert.deepStrictEqual(roles(seen[0]), ['user', 'assistant', 'tool', 'user'], 'results first, then the message: a call never splits from its result')
          const [cancelled, skipped] = toolOutputs(seen[0])
          assert.include(cancelled, 'cancelled: the user sent a message')
          assert.include(skipped, 'skipped: the user sent a message')
          assert.deepStrictEqual(seen[0]?.messages.at(-1), { role: 'user', content: 'stop waiting' })
        }),
      )
    }),
  )

  live('`next-step` lets the tool in flight finish and rides the next model call, reporting each state', () =>
    Effect.gen(function* () {
      const dirs = yield* scratch
      const reached = yield* Deferred.make<void>()
      const release = yield* Deferred.make<void>()
      const seen: Array<ModelRequest> = []
      yield* session(
        {
          home: dirs.home,
          workspace: dirs.workspace,
          agentLoop: { agents: [{ id: 'default', model, tools: ['fixture.wait'] }] },
          plugins: [fixtureTools({ reached, release })],
          turns: [
            { toolCalls: [{ name: 'fixture_wait', params: {} }] },
            request => {
              seen.push(request)
              return { text: ['done, and noted'] }
            },
          ],
        },
        Effect.gen(function* () {
          const kernel = yield* Kernel
          const threadId = yield* startThread('wait once')
          const events = yield* steerEvents(threadId, 3)
          const run = yield* kernel.invoke(agentRun, { threadId })
          yield* Deferred.await(reached)
          const steer = yield* kernel.invoke(agentSteer, { runId: run.runId, text: 'also note it' })
          assert.deepInclude(steer, { delivered: 'next-step', mode: 'next-step' })
          yield* Deferred.succeed(release, undefined)
          assert.strictEqual((yield* settled(run.runId)).state, 'completed')
          assert.deepStrictEqual(yield* Fiber.join(events), ['next-step:queued', 'next-step:delivered', 'next-step:applied'])
          assert.deepStrictEqual(toolOutputs(seen[0]), ['{"waited":true}'], 'the tool finished instead of being cancelled')
          assert.deepStrictEqual(roles(seen[0]), ['user', 'assistant', 'tool', 'user'])
        }),
      )
    }),
  )
})
