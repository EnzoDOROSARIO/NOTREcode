import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { contribute } from '@notrecode/kernel/contribution'
import { Kernel } from '@notrecode/kernel/kernel-service'
import { defineOperation } from '@notrecode/kernel/operation'
import { definePlugin } from '@notrecode/kernel/plugin'
import type { ScriptedStep } from '@notrecode/models'
import { reviewsAccept, reviewsList } from '@notrecode/reviews/contracts'
import { Effect, Option, PubSub, Queue, Ref, type Scope, Schema, Stream } from 'effect'
import { type Item, backlogCreate, backlogGet, backlogStart } from '../src/contracts.ts'
import { scratch, scriptedRoute, session, untilItem } from './harness.ts'

/**
 * What the backlog settles from, against a scripted landing queue: the newest entry of the thread, never the event that
 * woke it. `integrations.watch` replays every stored entry when a subscriber arrives, so an old `landed` is a normal
 * event — and a landing that completes between the enqueue and the waiting note leaves no event at all.
 */

/** One queue entry, as the backlog reads it off `integrations.list` and `landing.enqueue`. */
const Entry = Schema.Struct({
  id: Schema.String,
  thread: Schema.String,
  status: Schema.String,
  description: Schema.NullOr(Schema.String),
  note: Schema.NullOr(Schema.String),
  conflicts: Schema.Array(Schema.String),
  enqueuedAt: Schema.Number,
})
type Entry = typeof Entry.Type

const landingEnqueueOp = defineOperation({
  id: 'landing.enqueue',
  kind: 'mutation',
  input: Schema.Struct({
    source: Schema.optionalKey(Schema.String),
    thread: Schema.optionalKey(Schema.String),
    description: Schema.optionalKey(Schema.String),
  }),
  output: Schema.Struct({ integration: Schema.NullOr(Entry) }),
})

const integrationsListOp = defineOperation({
  id: 'integrations.list',
  kind: 'query',
  input: Schema.Struct({ thread: Schema.optionalKey(Schema.String) }),
  output: Schema.Array(Entry),
})

const integrationsWatchOp = defineOperation({
  id: 'integrations.watch',
  kind: 'subscription',
  input: Schema.Struct({ thread: Schema.optionalKey(Schema.String) }),
  output: Entry,
})

/**
 * The queue a test drives: `listed` is what `integrations.list` answers, `enqueueId` is the entry an enqueue makes, and
 * `reads` says when something read the list — the barrier that tells a settle ran, without sleeping.
 */
const scriptedLanding = (options: {
  readonly listed: Ref.Ref<ReadonlyArray<Entry>>
  readonly events: PubSub.PubSub<Entry>
  readonly reads: Queue.Queue<ReadonlyArray<Entry>>
  readonly enqueueId: string
}) =>
  definePlugin({
    id: 'scripted-landing',
    version: '1.0.0',
    operations: [landingEnqueueOp, integrationsListOp, integrationsWatchOp],
    setup: Effect.succeed([
      contribute(landingEnqueueOp).impl({
        name: 'scripted',
        run: input =>
          Effect.succeed({
            integration: {
              id: options.enqueueId,
              thread: input.thread ?? '',
              status: 'queued',
              description: input.description ?? null,
              note: null,
              conflicts: [],
              enqueuedAt: 1,
            },
          }),
      }),
      contribute(integrationsListOp).impl({
        name: 'scripted',
        run: input =>
          Effect.gen(function* () {
            const listed = yield* Ref.get(options.listed)
            const answer = input.thread === undefined ? listed : listed.filter(entry => entry.thread === input.thread)
            yield* Queue.offer(options.reads, answer)

            return answer
          }),
      }),
      contribute(integrationsWatchOp).impl({ name: 'scripted', run: () => Stream.fromPubSub(options.events) }),
    ]),
  })

const live = <A, E>(name: string, body: () => Effect.Effect<A, E, Scope.Scope | NodeServices.NodeServices>) =>
  it.live(name, () => Effect.scoped(Effect.provide(body(), NodeServices.layer)))

/** One scripted turn that writes a file, so the run has a real diff and its review gate opens. */
const reviewedTurn = (file: string): ReadonlyArray<ScriptedStep> => [
  { toolCalls: [{ name: 'fs_write', params: { path: file, content: 'changed\n' } }] },
  { text: ['done'] },
]

/** The entry a thread's own item answers to: its description names `b:<id>`, the way the accept enqueues it. */
const entryOf = (item: Item, thread: string, over: { readonly id: string; readonly status: string; readonly enqueuedAt: number }): Entry => ({
  id: over.id,
  thread,
  status: over.status,
  description: `b:${item.id} ${item.title}`,
  note: null,
  conflicts: [],
  enqueuedAt: over.enqueuedAt,
})

/** Accepts the item's pending review and answers the item's thread, so the test can script entries for it. */
const acceptedReview = (id: string) =>
  Effect.gen(function* () {
    const kernel = yield* Kernel
    const item = yield* kernel.invoke(backlogCreate, { title: id, status: 'todo' })
    const started = yield* kernel.invoke(backlogStart, { route: scriptedRoute, id: item.id, wait: true })
    yield* untilItem(item.id, each => each.status === 'review')
    const [review] = yield* kernel.invoke(reviewsList, { threadId: started.threadId, status: 'pending' })
    if (review === undefined) return yield* Effect.die('no pending review')
    yield* kernel.invoke(reviewsAccept, { reviewId: review.id })

    return { item, thread: started.threadId }
  })

/**
 * A settle read the queue and saw `entryId`: the read is the signal, so the wait is bounded and never a sleep, and an
 * earlier read that served other entries is skipped instead of counted. Used where the claim is that nothing changed.
 */
const servedWith = (reads: Queue.Queue<ReadonlyArray<Entry>>, entryId: string): Effect.Effect<void> =>
  Queue.take(reads).pipe(Effect.flatMap(served => (served.some(entry => entry.id === entryId) ? Effect.void : servedWith(reads, entryId))))

/** The item once `ready` holds, and undefined when it did not within the bound: a red names the state it was left in. */
const itemWithin = (id: string, ready: (item: Item) => boolean) =>
  Effect.gen(function* () {
    const kernel = yield* Kernel
    const settled = yield* untilItem(id, ready).pipe(Effect.timeoutOption('3 seconds'))
    if (Option.isSome(settled)) return settled.value
    const latest = yield* kernel.invoke(backlogGet, { id })

    return latest.item
  })

describe('a review the landing queue will finish', () => {
  live('a landing that parks and then lands still moves the item to done', () =>
    Effect.gen(function* () {
      const dirs = yield* scratch
      const listed = yield* Ref.make<ReadonlyArray<Entry>>([])
      const events = yield* PubSub.unbounded<Entry>()
      const reads = yield* Queue.unbounded<ReadonlyArray<Entry>>()
      yield* session(
        {
          home: dirs.home,
          workspace: dirs.workspace,
          turns: reviewedTurn('parked.txt'),
          backlog: { doneWhen: 'integrated' },
          workspaces: {},
          plugins: [scriptedLanding({ listed, events, reads, enqueueId: 'p0001' })],
        },
        Effect.gen(function* () {
          const { item, thread } = yield* acceptedReview('Parked then landed')
          const waiting = yield* untilItem(item.id, each => (each.attentionNote ?? '').includes('queued for landing'))
          assert.strictEqual(waiting.status, 'review')

          // The queue parks it: same line, settled as refused, with the recovery the queue gave.
          const parked = { ...entryOf(item, thread, { id: 'p0001', status: 'refused', enqueuedAt: 1 }), note: 'the gate refused it' }
          yield* Ref.set(listed, [parked])
          yield* PubSub.publish(events, parked)
          const blocked = yield* itemWithin(item.id, each => (each.attentionNote ?? '').includes('parked'))
          assert.include(blocked.attentionNote ?? '', 'parked')

          // Then the same item is queued again and this one lands: the park note is history, not a reason to ignore it.
          const landed = entryOf(item, thread, { id: 'p0002', status: 'landed', enqueuedAt: 2 })
          yield* Ref.set(listed, [parked, landed])
          yield* PubSub.publish(events, landed)
          const done = yield* itemWithin(item.id, each => each.status === 'done')
          assert.strictEqual(done.status, 'done', done.attentionNote ?? 'the item waited again')
          assert.strictEqual(done.attention, 'none')
        }),
      )
    }),
  )

  live('a replayed entry that landed earlier does not settle an item whose newest landing is still queued', () =>
    Effect.gen(function* () {
      const dirs = yield* scratch
      const listed = yield* Ref.make<ReadonlyArray<Entry>>([])
      const events = yield* PubSub.unbounded<Entry>()
      const reads = yield* Queue.unbounded<ReadonlyArray<Entry>>()
      yield* session(
        {
          home: dirs.home,
          workspace: dirs.workspace,
          turns: reviewedTurn('replayed.txt'),
          backlog: { doneWhen: 'integrated' },
          workspaces: {},
          plugins: [scriptedLanding({ listed, events, reads, enqueueId: 'q0002' })],
        },
        Effect.gen(function* () {
          const kernel = yield* Kernel
          const { item, thread } = yield* acceptedReview('Replayed landing')
          yield* untilItem(item.id, each => (each.attentionNote ?? '').includes('queued for landing'))

          const earlier = entryOf(item, thread, { id: 'q0001', status: 'landed', enqueuedAt: 1 })
          const newest = entryOf(item, thread, { id: 'q0002', status: 'queued', enqueuedAt: 2 })
          yield* Ref.set(listed, [earlier, newest])
          // The watch replays the thread's history: this event landed nothing current.
          yield* PubSub.publish(events, earlier)

          yield* servedWith(reads, 'q0001').pipe(Effect.timeoutOption('2 seconds'))
          const still = (yield* kernel.invoke(backlogGet, { id: item.id })).item
          assert.strictEqual(still.status, 'review', 'the newest landing is still queued, so the item waits')
          assert.include(still.attentionNote ?? '', 'queued for landing')
        }),
      )
    }),
  )

  live('a landing that settles before the waiting note is written still moves the item to done', () =>
    Effect.gen(function* () {
      const dirs = yield* scratch
      const listed = yield* Ref.make<ReadonlyArray<Entry>>([])
      const events = yield* PubSub.unbounded<Entry>()
      const reads = yield* Queue.unbounded<ReadonlyArray<Entry>>()
      yield* session(
        {
          home: dirs.home,
          workspace: dirs.workspace,
          turns: reviewedTurn('instant.txt'),
          backlog: { doneWhen: 'integrated' },
          workspaces: {},
          plugins: [scriptedLanding({ listed, events, reads, enqueueId: 'f0001' })],
        },
        Effect.gen(function* () {
          const kernel = yield* Kernel
          const item = yield* kernel.invoke(backlogCreate, { title: 'Landed at once', status: 'todo' })
          const started = yield* kernel.invoke(backlogStart, { route: scriptedRoute, id: item.id, wait: true })
          yield* untilItem(item.id, each => each.status === 'review')
          // The queue had already landed the line when the accept asked: newer than any note, and no event follows.
          yield* Ref.set(listed, [entryOf(item, started.threadId, { id: 'f0001', status: 'landed', enqueuedAt: 1 })])
          const [review] = yield* kernel.invoke(reviewsList, { threadId: started.threadId, status: 'pending' })
          if (review === undefined) return yield* Effect.die('no pending review')
          yield* kernel.invoke(reviewsAccept, { reviewId: review.id })

          const done = yield* itemWithin(item.id, each => each.status === 'done')
          assert.strictEqual(done.status, 'done', done.attentionNote ?? 'the item was left waiting for an event that never came')
          assert.strictEqual(done.attention, 'none')
        }),
      )
    }),
  )

  live('the waiting note says it is queued, and never asks for a fix', () =>
    Effect.gen(function* () {
      const dirs = yield* scratch
      const listed = yield* Ref.make<ReadonlyArray<Entry>>([])
      const events = yield* PubSub.unbounded<Entry>()
      const reads = yield* Queue.unbounded<ReadonlyArray<Entry>>()
      yield* session(
        {
          home: dirs.home,
          workspace: dirs.workspace,
          turns: reviewedTurn('queued.txt'),
          backlog: { doneWhen: 'integrated' },
          workspaces: {},
          plugins: [scriptedLanding({ listed, events, reads, enqueueId: 'd1234567' })],
        },
        Effect.gen(function* () {
          const { item, thread } = yield* acceptedReview('Queued only')
          yield* Ref.set(listed, [entryOf(item, thread, { id: 'd1234567', status: 'queued', enqueuedAt: 1 })])
          const waiting = yield* untilItem(item.id, each => (each.attentionNote ?? '').includes('queued for landing'))
          assert.strictEqual(waiting.attention, 'blocked')
          assert.include(waiting.attentionNote ?? '', 'accepted; queued for landing as integration d1234567')
          assert.include(waiting.attentionNote ?? '', 'it moves to done when that lands')
          assert.notInclude(waiting.attentionNote ?? '', 'Fix it', 'a queued landing is not a failure to fix')
        }),
      )
    }),
  )
})
