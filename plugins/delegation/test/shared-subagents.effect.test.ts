import { assert, describe, it } from '@effect/vitest'
import { CallerGrant, CurrentInvocation } from '@notrecode/kernel/invocation'
import { human } from '@notrecode/kernel-test/invocation'
import { Deferred, Effect, Fiber, Option, PubSub, Queue, Stream } from 'effect'
import { TestClock } from 'effect/testing'
import { SharedSubagents } from '../src/shared-subagents.ts'

/** A shared reader over threads whose answer the test sets, with every read and every running follower on record. */
const fixture = Effect.gen(function* () {
  const answers = new Map<string, string>()
  const reads: Array<string> = []
  const following = { now: 0, started: 0 }
  const moved = yield* PubSub.unbounded<ReadonlyArray<string>>()
  const shared = yield* SharedSubagents.make({
    memory: () => null,
    read: (threadId: string) =>
      Effect.gen(function* () {
        const { participant } = yield* CurrentInvocation
        const grant = yield* CallerGrant
        const viewer = `${participant.id}${grant === undefined ? '' : ` with ${[...grant].join('+')}`}`
        reads.push(`${viewer}: ${threadId}`)
        yield* Effect.yieldNow

        return Option.map(Option.fromNullishOr(answers.get(threadId)), text => `${text} for ${viewer}`)
      }),
    moves: () =>
      Stream.unwrap(
        Effect.gen(function* () {
          const changes = yield* PubSub.subscribe(moved)
          yield* Effect.acquireRelease(
            Effect.sync(() => {
              following.now += 1
              following.started += 1
            }),
            () => Effect.sync(() => (following.now -= 1)),
          )

          return Stream.fromSubscription(changes)
        }),
      ),
  })

  /** A page on these threads: its events in order, and a way to close it. */
  const page = (threads: ReadonlyArray<string>, viewer: string, grant?: ReadonlySet<string>) =>
    Effect.gen(function* () {
      const seen = yield* Queue.unbounded<string>()
      const fiber = yield* shared.watch(threads).pipe(
        Stream.runForEach(event => Queue.offer(seen, `${event.threadId} ${event.answer}`)),
        Effect.provideService(CurrentInvocation, human(viewer, { correlationId: 'test' })),
        Effect.provideService(CallerGrant, grant),
        Effect.forkScoped,
      )

      return { next: Queue.take(seen), waiting: Queue.size(seen), close: Fiber.interrupt(fiber) }
    })

  return { answers, reads, following, move: (ids: ReadonlyArray<string>) => PubSub.publish(moved, ids), page, viewers: shared.viewers }
})

describe('one reader of the subagents for every open page', () => {
  it.effect('two pages of one viewer read a thread once, and both get every change', () =>
    Effect.gen(function* () {
      const { answers, reads, following, move, page } = yield* fixture
      answers.set('a', 'one').set('b', 'one')
      const first = yield* page(['a'], 'alice')
      const second = yield* page(['a', 'b'], 'alice')
      assert.deepStrictEqual([yield* first.next, yield* second.next, yield* second.next], ['a one for alice', 'a one for alice', 'b one for alice'])
      assert.deepStrictEqual(reads, ['alice: a', 'alice: b'], 'a thread both pages follow is read once')

      answers.set('a', 'two')
      yield* move(['a'])
      assert.deepStrictEqual([yield* first.next, yield* second.next], ['a two for alice', 'a two for alice'])
      assert.deepStrictEqual(reads.slice(2), ['alice: a'], 'one change, one read')
      assert.strictEqual(following.started, 1)
    }).pipe(Effect.scoped),
  )

  it.effect('ends with its last page, and starts from nothing for the next one', () =>
    Effect.gen(function* () {
      const { answers, following, page, viewers } = yield* fixture
      answers.set('a', 'one')
      const first = yield* page(['a'], 'alice')
      const second = yield* page(['a'], 'alice')
      yield* first.next
      yield* second.next

      yield* first.close
      assert.deepStrictEqual([following.now, viewers()], [1, 1], 'a page is still open')
      yield* second.close
      assert.deepStrictEqual([following.now, viewers()], [0, 0], 'nothing runs or is kept without a page')

      answers.set('a', 'two')
      const third = yield* page(['a'], 'alice')
      assert.strictEqual(yield* third.next, 'a two for alice', 'no answer of the closed pages comes back')
    }).pipe(Effect.scoped),
  )

  it.effect('two viewers with different rights never share an answer', () =>
    Effect.gen(function* () {
      const { answers, page, viewers } = yield* fixture
      answers.set('a', 'one')
      const all = yield* page(['a'], 'alice')
      const limited = yield* page(['a'], 'alice', new Set(['threads.list']))
      const other = yield* page(['a'], 'bob')
      assert.deepStrictEqual(
        [yield* all.next, yield* limited.next, yield* other.next],
        ['a one for alice', 'a one for alice with threads.list', 'a one for bob'],
      )
      assert.strictEqual(viewers(), 3)
    }).pipe(Effect.scoped),
  )

  it.effect('a page that closes while its read runs leaves the read to the page still open', () =>
    Effect.gen(function* () {
      const started = yield* Deferred.make<void>()
      let calls = 0
      const shared = yield* SharedSubagents.make({
        memory: () => null,
        read: () =>
          Effect.suspend(() => {
            calls += 1
            return calls === 1 ? Effect.andThen(Deferred.succeed(started, undefined), Effect.never) : Effect.succeed(Option.some('read'))
          }),
        moves: () => Stream.never,
      })
      const first = yield* shared.watch(['a']).pipe(Stream.runDrain, Effect.forkScoped)
      yield* Deferred.await(started)
      const second = yield* shared.watch(['a']).pipe(Stream.runHead, Effect.forkScoped)
      yield* Effect.yieldNow
      yield* Fiber.interrupt(first)
      assert.deepStrictEqual(yield* Fiber.join(second), Option.some({ threadId: 'a', answer: 'read' }))
    }).pipe(Effect.scoped),
  )

  it.effect('a page that opens later gets the kept answer at once, and a read of its own only when that is 30 s old', () =>
    Effect.gen(function* () {
      const { answers, reads, page } = yield* fixture
      answers.set('a', 'one')
      const first = yield* page(['a'], 'alice')
      yield* first.next
      answers.set('a', 'two')

      const second = yield* page(['a'], 'alice')
      assert.strictEqual(yield* second.next, 'a one for alice')
      assert.strictEqual(reads.length, 1)

      yield* TestClock.adjust('30 seconds')
      const third = yield* page(['a'], 'alice')
      assert.strictEqual(yield* third.next, 'a one for alice', 'the last answer first')
      assert.deepStrictEqual([yield* third.next, yield* first.next], ['a two for alice', 'a two for alice'], 'then the change, to every page')
      assert.strictEqual(reads.length, 2)
    }).pipe(Effect.scoped),
  )

  it.effect('a follower that breaks starts again and reads every followed thread', () =>
    Effect.gen(function* () {
      let runs = 0
      const answer = { text: 'one' }
      const shared = yield* SharedSubagents.make({
        memory: () => null,
        read: () => Effect.sync(() => Option.some(answer.text)),
        moves: () => {
          runs += 1
          return runs === 1 ? Stream.die('broken') : Stream.never
        },
      })
      const seen = yield* Queue.unbounded<string>()
      yield* shared.watch(['a']).pipe(
        Stream.runForEach(event => Queue.offer(seen, event.answer)),
        Effect.forkScoped,
      )
      assert.strictEqual(yield* Queue.take(seen), 'one')
      answer.text = 'two'
      yield* TestClock.adjust('5 seconds')
      assert.strictEqual(yield* Queue.take(seen), 'two')
      assert.strictEqual(runs, 2)
    }).pipe(Effect.scoped),
  )
})
