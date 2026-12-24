// @vitest-environment happy-dom
import { Subscription } from '@effect/ui'
import { HtmlScene } from '@effect/ui/html/testing'
import { Locator } from '@effect/ui/testing'
import { assert, describe, it } from '@effect/vitest'
import { type AgentEvent, agentEvents } from '@notrecode/agent-loop/contracts'
import { contribute } from '@notrecode/kernel/contribution'
import { CurrentInvocation } from '@notrecode/kernel/invocation'
import { makeKernel } from '@notrecode/kernel/kernel'
import { definePlugin } from '@notrecode/kernel/plugin'
import { human } from '@notrecode/kernel-test/invocation'
import { IslandEvents } from '@notrecode/web-plugin'
import { KernelClient } from '@notrecode/web-plugin/client'
import { Deferred, Effect, Ref, Stream } from 'effect'
import { TestClock } from 'effect/testing'
import { threadWorkBanner, threadWorkEntries, workCard } from '../src/ui-metadata.ts'
import threadWorkBannerIsland, {
  DeclineAsk,
  LoadThreadWork,
  StartThreadWork,
  ThreadWorkBanner,
  ThreadWorkBannerMessage,
  ThreadWorkBannerNoDeps,
  threadWorkChanges,
} from '../src/ui/thread-work-banner.ts'

const part = Locator.attr('data-part', 'thread-work')
const row = (id: string) => ({ key: `p:${id}`, project: 'p', id, proposed: false })

const started = (threadId: string) =>
  Effect.gen(function* () {
    const s = yield* HtmlScene.make(ThreadWorkBannerNoDeps, {})

    s.expectHas(StartThreadWork.make()).resolve(StartThreadWork, ThreadWorkBannerMessage.Started({ threadId }))
    s.expectHas(LoadThreadWork.make({ threadId }))
    return s
  })

/** How many times the banner is told to read again once `agent.events` delivered `events` and stayed open. */
const refreshesAfter = (events: ReadonlyArray<AgentEvent>) =>
  Effect.gen(function* () {
    const alice = human('alice')
    const sent = yield* Deferred.make<void>()
    const kernel = yield* makeKernel([
      definePlugin({
        id: 'agent-events-fixture',
        version: '1.0.0',
        operations: [agentEvents],
        setup: Effect.succeed([
          contribute(agentEvents).impl({
            name: 'impl',
            run: () =>
              Stream.fromIterable(events.map((event, cursor) => ({ _tag: 'Delivery' as const, cursor, event }))).pipe(
                Stream.concat(Stream.fromEffect(Deferred.succeed(sent, undefined)).pipe(Stream.drain)),
                Stream.concat(Stream.never),
              ),
          }),
        ]),
      }),
    ])
    const client = KernelClient.of({
      participant: alice.participant,
      invoke: (operation, input) => kernel.invoke(operation, input).pipe(Effect.provideService(CurrentInvocation, alice)),
      invokeById: (operation, input) => kernel.invokeEncoded(operation, input).pipe(Effect.provideService(CurrentInvocation, alice)),
      stream: (operation, input) => kernel.stream(operation, input).pipe(Stream.provideService(CurrentInvocation, alice)),
      generations: Stream.empty,
      status: Stream.empty,
      nextAttempt: Stream.empty,
      retryNow: Effect.void,
      protocol: Effect.succeed(2),
      backlog: Effect.succeed({ streams: 0, queued: 0 }),
    })
    const refreshes = yield* Ref.make(0)
    yield* threadWorkChanges('t1').pipe(
      Stream.runForEach(() => Ref.update(refreshes, count => count + 1)),
      Effect.provideService(KernelClient, client),
      Effect.forkChild,
    )
    yield* Deferred.await(sent)
    // The deliveries cross several fibers before they reach the debounce: let them arrive, then move time.
    yield* Effect.forEach(Array.from({ length: 50 }), () => Effect.yieldNow, { discard: true })
    yield* TestClock.adjust('1 second')
    return yield* Ref.get(refreshes)
  }).pipe(Effect.scoped)

describe('the thread work dock item', () => {
  it.effect('sits in the composer dock after the automations, and the threadWork setting picks the line, the card, both or neither', () =>
    Effect.sync(() => {
      assert.deepStrictEqual(threadWorkBanner, {
        _tag: 'SlotItem',
        plugin: 'workstream',
        slot: 'thread.composer.dock',
        id: 'workstream.thread-work-banner',
        rank: 350,
        title: 'Workstream',
        source: { _tag: 'Island', module: '@notrecode/workstream/ui/thread-work-banner' },
      })
      assert.deepStrictEqual(threadWorkEntries('both'), [threadWorkBanner, workCard])
      assert.deepStrictEqual(threadWorkEntries('banner'), [threadWorkBanner])
      assert.deepStrictEqual(threadWorkEntries('card'), [workCard])
      assert.deepStrictEqual(threadWorkEntries('none'), [])
      assert.strictEqual(threadWorkBannerIsland.component, ThreadWorkBanner)
      assert.strictEqual(threadWorkBannerIsland.events, IslandEvents)
    }),
  )

  it.effect('draws nothing for a thread linked to no work', () =>
    Effect.gen(function* () {
      const s = yield* started('t1')
      s.resolve(LoadThreadWork, ThreadWorkBannerMessage.Loaded({ rows: [] }))
      s.expect(part).toHaveAttribute('hidden')
    }),
  )

  it.effect('folded, counts what landed and names the first open row; unfolded, a row opens the Workstreams panel on it', () =>
    Effect.gen(function* () {
      const s = yield* started('t1')
      s.resolve(
        LoadThreadWork,
        ThreadWorkBannerMessage.Loaded({
          rows: [
            { ...row('ak000001'), title: 'Board stages from Work-Done', stage: 'landed', stageText: 'Landed' },
            { ...row('ak000002'), title: 'Questions without waiting', stage: 'built', stageText: 'Built · #2 to land' },
            { ...row('ak000003'), title: 'Workstream banner', stage: 'in-progress', stageText: 'In progress' },
          ],
        }),
      )
      s.expect(Locator.attr('data-thread-work-action', 'toggle')).toHaveText('Workstream1/3Questions without waitingBuilt · #2 to land')
      s.expect(Locator.attr('data-thread-work-row', 'p:ak000001')).toBeAbsent()
      s.click(Locator.attr('data-thread-work-action', 'toggle'))
      s.expect(Locator.attr('data-thread-work-action', 'toggle')).toHaveAttribute('aria-expanded', 'true')
      s.expect(Locator.attr('data-part', 'thread-work-next')).toBeAbsent()
      s.expect(Locator.attr('data-thread-work-row', 'p:ak000003')).toHaveText('Workstream bannerIn progress')
      s.click(Locator.attr('data-thread-work-row', 'p:ak000002')).emitted(
        IslandEvents.OpenPanel({ kind: 'workstream.work', params: { thread: 't1', item: 'p:ak000002' } }),
      )
    }),
  )

  it.effect('an ask captured from a relayed owner message, still open, is declined in one press and the rows reload', () =>
    Effect.gen(function* () {
      const s = yield* started('t1')
      s.resolve(
        LoadThreadWork,
        ThreadWorkBannerMessage.Loaded({
          rows: [
            { ...row('ak000004'), title: 'Wrong split of a sentence', stage: 'queued', stageText: 'Queued', proposed: true },
            { ...row('ak000005'), title: 'Workstream banner', stage: 'in-progress', stageText: 'In progress' },
          ],
        }),
      )
      s.click(Locator.attr('data-thread-work-action', 'toggle'))
      s.expect(Locator.attr('data-thread-work-decline', 'p:ak000005')).toBeAbsent()
      s.click(Locator.attr('data-thread-work-decline', 'p:ak000004'))
      s.expectHas(DeclineAsk.make({ threadId: 't1', project: 'p', id: 'ak000004' })).resolve(
        DeclineAsk,
        ThreadWorkBannerMessage.Loaded({ rows: [{ ...row('ak000005'), title: 'Workstream banner', stage: 'in-progress', stageText: 'In progress' }] }),
      )
      s.expect(Locator.attr('data-thread-work-row', 'p:ak000004')).toBeAbsent()
    }),
  )

  it.effect('reads again when the thread changes, so a row that landed is counted without reopening the thread', () =>
    Effect.gen(function* () {
      const s = yield* started('t1')
      const changes = Subscription.keyOf('changes', ['t1'])
      const banner = { ...row('ak000003'), title: 'Workstream banner' }
      s.resolve(LoadThreadWork, ThreadWorkBannerMessage.Loaded({ rows: [{ ...banner, stage: 'in-progress', stageText: 'In progress' }] }))
      s.expect(Locator.attr('data-part', 'thread-work-count')).toHaveText('0/1')
      assert.deepStrictEqual([...s.subscriptions], [changes, 'tick'])
      s.subscription(changes, ThreadWorkBannerMessage.Refresh())
      s.expectHas(LoadThreadWork.make({ threadId: 't1' })).resolve(
        LoadThreadWork,
        ThreadWorkBannerMessage.Loaded({ rows: [{ ...banner, stage: 'landed', stageText: 'Landed' }] }),
      )
      s.expect(Locator.attr('data-part', 'thread-work-count')).toHaveText('1/1')
      // Nothing is left to land: only the thread's own changes are followed.
      assert.deepStrictEqual([...s.subscriptions], [changes])
    }),
  )

  it.effect('a burst of ended tool calls and the end of the turn ask for one read, streamed text for none', () =>
    Effect.gen(function* () {
      const base = { runId: 'r1', threadId: 't1', step: 0 }
      assert.strictEqual(
        yield* refreshesAfter([
          { _tag: 'ToolFinished', ...base, callId: 'c1', isError: false },
          { _tag: 'ToolFinished', ...base, callId: 'c2', isError: false },
          { _tag: 'TurnFinished', ...base, stopReason: 'stop' },
        ]),
        1,
      )
      assert.strictEqual(yield* refreshesAfter([{ _tag: 'TextDelta', ...base, delta: 'Done' }]), 0)
    }),
  )

  it.effect('a failed read says so instead of drawing nothing', () =>
    Effect.gen(function* () {
      const s = yield* started('t1')
      s.resolve(LoadThreadWork, ThreadWorkBannerMessage.Failed({ message: "Could not read the thread's work: offline" }))
      s.expect(Locator.attr('role', 'alert')).toHaveText("Could not read the thread's work: offline")
    }),
  )
})
