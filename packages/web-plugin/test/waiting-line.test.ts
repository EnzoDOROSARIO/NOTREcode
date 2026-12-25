import { assert, describe, it } from '@effect/vitest'
import { defineOperation } from '@notrecode/kernel/operation'
import type { ConnectionStatus, TransportClient } from '@notrecode/transport/client'
import { Deferred, Effect, Fiber, Queue, Schema, Stream, SubscriptionRef } from 'effect'
import { TestClock } from 'effect/testing'
import { changeEvents } from '../src/change-signals.ts'
import { pageSignalTiming } from '../src/page-signal-timing.ts'
import { signalTiming } from '../src/signal-timing.ts'
import { KernelClient } from '../src/client.ts'
import { WaitingLine } from '../src/waiting-line.ts'

/**
 * Opening a long thread sent 109 to 144 calls in its first second (live, 2026-12-24), most of them for chips, badges and
 * folded strips, ahead of the messages the person came for.
 */

const Named = Schema.Struct({ name: Schema.String })
const chip = defineOperation({ id: 'waiting-line.chip', kind: 'query', input: Named, output: Schema.String })
const olderPage = defineOperation({ id: 'waiting-line.older-page', kind: 'query', input: Named, output: Schema.String })
const write = defineOperation({ id: 'waiting-line.write', kind: 'mutation', input: Named, output: Schema.String })
const feed = defineOperation({ id: 'waiting-line.feed', kind: 'subscription', input: Named, output: Schema.String })

/** A connection that notes each call as it leaves and answers one only when the test says so. */
const page = () => {
  const sent: Array<string> = []
  const answers = new Map<string, Deferred.Deferred<string>>()
  const answerOf = (name: string) => {
    const known = answers.get(name) ?? Deferred.makeUnsafe<string>()
    answers.set(name, known)

    return known
  }
  const nameOf = <I>(input: I) => Schema.decodeUnknownSync(Named)(input).name
  const leaves = <I>(input: I) =>
    Effect.suspend(() => {
      sent.push(nameOf(input))

      return Deferred.await(answerOf(nameOf(input)))
    })
  const client: TransportClient = {
    participant: { id: 'alice', kind: 'human' },
    invoke: (operation, input) => leaves(input).pipe(Effect.flatMap(Schema.decodeUnknownEffect(operation.output)), Effect.orDie),
    invokeById: (_operation, input) => leaves(input),
    stream: (operation, input) =>
      Stream.fromEffect(leaves(input).pipe(Effect.flatMap(Schema.decodeUnknownEffect(operation.output)), Effect.orDie)).pipe(Stream.concat(Stream.never)),
    generations: Stream.empty,
    status: Stream.empty,
    nextAttempt: Stream.empty,
    retryNow: Effect.void,
    protocol: Effect.succeed(2),
    backlog: Effect.succeed({ streams: 0, queued: 0 }),
  }

  return {
    client,
    waits: WaitingLine.behind({ client }),
    line: WaitingLine.of(client),
    sent,
    answer: (name: string) => Effect.andThen(Deferred.succeed(answerOf(name), name), settled),
  }
}

const settled = TestClock.adjust(0)
/** A connection's state passes several streams before a view hears of it. */
const steps = Effect.repeat(settled, { times: 20 })
const names = (count: number, prefix = 'chip') => Array.from({ length: count }, (_, index) => `${prefix}-${index + 1}`)
const askChips = (client: TransportClient, asked: ReadonlyArray<string>) =>
  Effect.forEach(asked, name => Effect.forkScoped(client.invoke(chip, { name }))).pipe(Effect.tap(() => settled))

describe('WaitingLine', () => {
  it.effect('holds every read back until the first messages are shown, then sends twelve at a time in the order asked', () =>
    Effect.gen(function* () {
      const t = page()
      yield* t.line.opens('thread')
      yield* askChips(t.waits, names(14))
      assert.deepStrictEqual(t.sent, [])
      yield* t.line.shown('thread')
      yield* settled
      assert.deepStrictEqual(t.sent, names(12))
      yield* t.answer('chip-2')
      assert.deepStrictEqual(t.sent, names(13))
    }),
  )

  it.effect('the reads held to four while the messages were late go on to twelve the moment they are shown', () =>
    Effect.gen(function* () {
      const t = page()
      yield* t.line.opens('thread')
      yield* askChips(t.waits, names(14))
      yield* TestClock.adjust('2 seconds')
      assert.deepStrictEqual(t.sent, names(4))
      yield* t.line.shown('thread')
      yield* settled
      assert.deepStrictEqual(t.sent, names(12))
    }),
  )

  it.effect('a busy server that shows no messages for 2 s still gets four at a time, never all at once', () =>
    Effect.gen(function* () {
      const t = page()
      yield* t.line.opens('thread')
      yield* askChips(t.waits, names(12))
      yield* TestClock.adjust(1_999)
      assert.deepStrictEqual(t.sent, [])
      yield* TestClock.adjust(1)
      assert.deepStrictEqual(t.sent, names(4))
      yield* TestClock.adjust(1_999)
      assert.deepStrictEqual(t.sent, names(4), 'a slow read keeps its place')
      yield* TestClock.adjust(1)
      assert.deepStrictEqual(t.sent, names(8), 'until 2 s went by without an answer')
    }),
  )

  it.effect('the older page a person scrolls to leaves before every read that has not started', () =>
    Effect.gen(function* () {
      const t = page()
      yield* t.line.opens('thread')
      yield* askChips(t.waits, names(14))
      yield* t.line.shown('thread')
      yield* settled
      yield* Effect.forkScoped(t.client.invoke(olderPage, { name: 'older' }))
      yield* settled
      assert.deepStrictEqual(t.sent, [...names(12), 'older'], 'the page went out while all twelve slow answers were still missing')
      yield* t.answer('chip-1')
      assert.deepStrictEqual(t.sent, [...names(12), 'older', 'chip-13'])
    }),
  )

  it.effect('more open feeds than places do not stop the reads behind them', () =>
    Effect.gen(function* () {
      const t = page()
      yield* t.line.opens('thread')
      const feeds = names(14, 'feed')
      yield* Effect.forEach(feeds, name => Effect.forkScoped(Stream.runDrain(t.waits.stream(feed, { name }))))
      yield* askChips(t.waits, names(1))
      yield* t.line.shown('thread')
      yield* settled
      assert.deepStrictEqual(t.sent, feeds.slice(0, 12))
      yield* t.answer('feed-1')
      assert.deepStrictEqual(t.sent, feeds.slice(0, 13), 'a feed that spoke gave its place back and stays open')
      yield* TestClock.adjust(250)
      assert.deepStrictEqual(t.sent, [...feeds, 'chip-1'], 'quiet feeds gave theirs back too')
    }),
  )

  it.effect('a page without a thread, an empty thread and a second panel each let the line go on', () =>
    Effect.gen(function* () {
      const none = page()
      yield* askChips(none.waits, ['chip'])
      assert.deepStrictEqual(none.sent, [], 'the page does not know yet whether it opens a thread')
      yield* none.line.noThread
      yield* settled
      assert.deepStrictEqual(none.sent, ['chip'])

      const two = page()
      yield* two.line.opens('left')
      yield* two.line.opens('right')
      yield* askChips(two.waits, ['chip'])
      yield* two.line.shown('left')
      yield* settled
      assert.deepStrictEqual(two.sent, [], 'the other panel still waits for its messages')
      yield* two.line.shown('right')
      yield* settled
      assert.deepStrictEqual(two.sent, ['chip'])
    }),
  )

  it.effect('a page nobody tells anything starts by itself after 2 s', () =>
    Effect.gen(function* () {
      const t = page()
      yield* askChips(t.waits, ['chip'])
      yield* TestClock.adjust('2 seconds')
      assert.deepStrictEqual(t.sent, ['chip'])
    }),
  )

  it.effect('the same read asked twice leaves together, so the connection sends it once, and takes one place', () =>
    Effect.gen(function* () {
      const t = page()
      yield* t.line.opens('thread')
      yield* askChips(t.waits, [...names(13), 'chip-1'])
      yield* t.line.shown('thread')
      yield* settled
      assert.deepStrictEqual(t.sent.toSorted(), ['chip-1', ...names(12)].toSorted())
      yield* askChips(t.waits, ['chip-2'])
      assert.strictEqual(t.sent.filter(name => name === 'chip-2').length, 2, 'one asked while its answer is on the way joins it')
      yield* t.answer('chip-1')
      assert.strictEqual(t.sent.at(-1), 'chip-13')
      assert.strictEqual(t.sent.length, 15)
    }),
  )

  it.effect('a write, and a read the person pressed for, leave at once', () =>
    Effect.gen(function* () {
      const t = page()
      yield* t.line.opens('thread')
      yield* Effect.forkScoped(t.waits.invoke(write, { name: 'write' }))
      yield* Effect.forkScoped(WaitingLine.behind({ client: t.client, asked: () => true }).invoke(chip, { name: 'pressed' }))
      yield* settled
      assert.deepStrictEqual(t.sent, ['write', 'pressed'])
    }),
  )

  it.effect('a read whose view goes away gives its place back, waiting or sent', () =>
    Effect.gen(function* () {
      const t = page()
      yield* t.line.opens('thread')
      const [first, ...rest] = yield* askChips(t.waits, names(14))
      yield* t.line.shown('thread')
      yield* settled
      const waiting = rest.at(11)
      if (first === undefined || waiting === undefined) return assert.fail('fourteen reads were asked')
      yield* Fiber.interrupt(waiting)
      yield* Fiber.interrupt(first)
      yield* settled
      assert.deepStrictEqual(t.sent, [...names(12), 'chip-14'])
    }),
  )

  const reconnecting = Effect.gen(function* () {
    pageSignalTiming.now = signalTiming
    const t = page()
    const status = yield* SubscriptionRef.make<ConnectionStatus>('connected')
    const client: TransportClient = { ...t.client, status: SubscriptionRef.changes(status) }
    const messages = yield* Queue.unbounded<string>()
    const readAgain: Array<string> = []
    const line = WaitingLine.of(client)
    line.threads.add('thread')
    yield* Effect.forkScoped(Stream.runForEach(Stream.fromQueue(messages), () => line.shown('thread')))
    yield* changeEvents({}).pipe(
      Stream.runForEach(() => Effect.sync(() => readAgain.push('read'))),
      Effect.provideService(KernelClient, KernelClient.of(client)),
      Effect.forkScoped,
    )
    yield* Queue.offer(messages, 'first page')
    yield* steps
    yield* SubscriptionRef.set(status, 'reconnecting')
    yield* steps
    yield* SubscriptionRef.set(status, 'connected')
    yield* steps

    return { readAgain, messages }
  })

  it.effect('after a lost connection, views read again only once the open thread has its messages', () =>
    Effect.gen(function* () {
      const { readAgain, messages } = yield* reconnecting
      yield* TestClock.adjust('1 second')
      yield* steps
      assert.deepStrictEqual(readAgain, [])
      yield* Queue.offer(messages, 'what came during the cut')
      yield* steps
      assert.deepStrictEqual(readAgain, ['read'])
    }),
  )

  it.effect('after a lost connection, a thread that never answers holds the views back two seconds at most', () =>
    Effect.gen(function* () {
      const { readAgain } = yield* reconnecting
      yield* TestClock.adjust('1999 millis')
      yield* steps
      assert.deepStrictEqual(readAgain, [])
      yield* TestClock.adjust('1 millis')
      yield* steps
      assert.deepStrictEqual(readAgain, ['read'])
    }),
  )
})
