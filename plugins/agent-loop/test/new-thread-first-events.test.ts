import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { Kernel } from '@notrecode/kernel/kernel-service'
import { runsApprove, runsGet } from '@notrecode/runs'
import { messagesSend, threadsCreate } from '@notrecode/threads/contracts'
import { openThread, ThreadViewMessage, type ThreadViewModel, ThreadViewPart } from '@notrecode/threads/web/thread-view-part'
import { agentReads } from '@notrecode/web-plugin/agent-reads'
import { KernelClient } from '@notrecode/web-plugin/client'
import { SceneKernel } from '@notrecode/web-testing/scenes/kernel'
import { Effect, Stream } from 'effect'
import { agentEvents, agentRun, isAgentProgress } from '../src/index.ts'
import { scratch, session } from './harness.ts'

/**
 * A page that creates a thread asks for its first turn and watches the thread at the same time. A turn that asks for
 * approval before the watch attached showed no card and no waiting tool row until a reload: `agent.events` is live from
 * the moment it opens, and an approval is said once. The page now opens the watch where `agent.run` says the turn began.
 */

const page = (): ThreadViewModel => openThread(ThreadViewPart.init().model, '', '', undefined)

/** The thread's turn events as the page subscribes to them for this model, up to and including `last`. */
const readThrough = (model: ThreadViewModel, last: string) =>
  Effect.gen(function* () {
    const watch = ThreadViewPart.subscriptions(model, message => message).find(each => each.key.split(':')[0] === 'agent')
    if (watch === undefined) return assert.fail('the page does not watch its thread’s turns')
    const messages = yield* watch.stream.pipe(
      Stream.takeUntil(message => message._tag === 'ReceivedAgentEvent' && message.event._tag === last),
      Stream.runCollect,
      Effect.timeout('5 seconds'),
    )
    const tags = messages.flatMap(message => (message._tag === 'ReceivedAgentEvent' ? [message.event._tag] : []))

    return { tags, model: messages.reduce((read, message) => ThreadViewPart.update(read, message).model, model) }
  })

describe('a new thread’s first turn', () => {
  it.live('an approval asked before the page’s watch opened still reaches it, once', () =>
    Effect.gen(function* () {
      const dirs = yield* scratch
      yield* session(
        {
          home: dirs.home,
          workspace: dirs.workspace,
          agentLoop: { agents: [{ id: 'careful', model: 'scripted/default', approvalMode: 'ask' }] },
          turns: [{ toolCalls: [{ name: 'fs_write', params: { path: 'a.txt', content: 'one' } }] }, { text: ['done'] }],
        },
        Effect.gen(function* () {
          const kernel = yield* Kernel
          const before = agentReads.of()
          yield* Effect.acquireRelease(
            Effect.sync(() =>
              agentReads.provide({
                ...before,
                events: (_client, input) =>
                  kernel.stream(agentEvents, input).pipe(
                    Stream.filter(isAgentProgress),
                    Stream.map(({ cursor, event }) => ({ cursor, event })),
                  ),
              }),
            ),
            () => Effect.sync(() => agentReads.provide(before)),
          )
          const thread = yield* kernel.invoke(threadsCreate, { title: 'write a file' })
          yield* kernel.invoke(messagesSend, { thread: thread.id, parts: [{ _tag: 'Text', text: 'write a file' }] })
          const created = ThreadViewPart.update(
            page(),
            ThreadViewMessage.CreatedThread({ threadId: thread.id, title: 'write a file', text: 'write a file', correlationId: '', posted: true }),
          ).model
          // The whole step ran and asked before the page opens its watch.
          const run = yield* kernel.invoke(agentRun, { threadId: thread.id, agent: 'careful', wait: true })
          assert.strictEqual(run.state, 'waitingApproval')
          if (run.eventsFrom === undefined) return assert.fail('agent.run did not say where the turn’s events begin')
          const started = ThreadViewPart.update(created, ThreadViewMessage.StartedRun({ runId: run.runId, eventsFrom: run.eventsFrom })).model

          const asked = yield* readThrough(started, 'ApprovalNeeded')
          assert.include(asked.tags, 'StepStarted', 'the turn is read from its beginning')
          assert.isNotEmpty(Object.keys(asked.model.toolStatus), 'the tool row shows its state')

          // A page that comes back (the panel was hidden, then shown) goes on after what it read.
          const approval = (yield* kernel.invoke(runsGet, { runId: run.runId })).pendingApproval
          yield* kernel.invoke(runsApprove, { runId: run.runId, approval: approval?.key ?? '' })
          const rest = yield* readThrough(asked.model, 'TurnFinished')
          assert.notInclude(rest.tags, 'ApprovalNeeded', 'nothing is said twice')
        }).pipe(
          Effect.scoped,
          Effect.provideServiceEffect(
            KernelClient,
            Effect.map(SceneKernel.make({ scene: 'new-thread-first-events', fixtures: [] }), scene => KernelClient.of(scene.client)),
          ),
        ),
      )
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  )
})
