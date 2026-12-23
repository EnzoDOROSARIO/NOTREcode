import { assert, describe, it } from '@effect/vitest'
import { makeKernelWithBus } from '@notrecode/events-bus/testing'
import { CurrentInvocation, withInvocation } from '@notrecode/kernel/invocation'
import type { KernelShape } from '@notrecode/kernel/kernel-service'
import { KernelClient } from '@notrecode/web-plugin/client'
import { Effect, Fiber, Queue, Ref, Schema, Stream } from 'effect'
import { TestClock } from 'effect/testing'
import { type MessagePart, type MessagesEvent, messagesSend } from '../src/contracts.ts'
import { threadsPlugin } from '../src/index.ts'
import { latestMessages, threadChanged } from '../src/ui/latest-messages.ts'
import { agent, alice, createThread, database, watchMessages } from './harness.ts'

/**
 * 2026-12-19: a thread tab opened `messages.watch { tail: 1 }` twice, for the route chip and the subagent rows: the
 * transport client shares a stream with a late reader only when it replays. On a live page with agents running, the
 * chips and cards that follow it read again on every message: `threads.model`, `usage.thread`, `processes.list` and
 * `reviews.threadDiff` each about 35 times in 63 s for 3 threads.
 */

const snapshot = (cursor: number): MessagesEvent => ({ _tag: 'Snapshot', thread: 't1', messages: [], cursor })

/** Records the input and options of every stream a reader opens, and answers it with `events`. */
const recording = (options: { readonly opened: Ref.Ref<ReadonlyArray<string>>; readonly events: Stream.Stream<MessagesEvent> }): KernelClient['Service'] => ({
  participant: { id: 'local', kind: 'human' },
  invoke: operation => Effect.die(`no ${operation.id} in this test`),
  invokeById: operation => Effect.die(`no ${operation} in this test`),
  stream: (operation, input, streamOptions) =>
    Stream.unwrap(
      Effect.as(
        Ref.update(options.opened, all => [...all, `${operation.id} ${JSON.stringify(input)} ${JSON.stringify(streamOptions)}`]),
        options.events.pipe(
          Stream.mapEffect(event => Schema.decodeUnknownEffect(operation.output)(event)),
          Stream.orDie,
        ),
      ),
    ),
  generations: Stream.empty,
  status: Stream.empty,
  nextAttempt: Stream.empty,
  retryNow: Effect.void,
  protocol: Effect.succeed(2),
  backlog: Effect.succeed({ streams: 0, queued: 0 }),
})

/** A page's client over a real kernel, so the server's own page view answers. */
const clientOf = (kernel: KernelShape): KernelClient['Service'] => ({
  ...recording({ opened: Ref.makeUnsafe<ReadonlyArray<string>>([]), events: Stream.empty }),
  stream: (operation, input) => kernel.stream(operation, input).pipe(Stream.provideService(CurrentInvocation, alice), Stream.orDie),
})

const bytesOf = (event: MessagesEvent) => new TextEncoder().encode(JSON.stringify(event)).length

const messageOf = (event: MessagesEvent) => (event._tag === 'Snapshot' ? event.messages.at(-1) : event.message)

/** Lets every fiber that can run do so, at the same clock time. */
const settled = Effect.repeat(Effect.yieldNow, { times: 50 })

/** Runs an effect that sleeps while the test's clock moves 10 s, in small steps so each new sleep is met. */
const whileTimePasses = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
  Effect.gen(function* () {
    const running = yield* Effect.forkChild(effect)
    yield* Effect.repeat(settled.pipe(Effect.andThen(TestClock.adjust('500 millis'))), { times: 20 })

    return yield* Fiber.join(running)
  })

describe('a thread’s latest messages', () => {
  it.effect('ask the newest message of the thread and replay it to a late reader, so a page shares one stream', () =>
    Effect.gen(function* () {
      const opened = yield* Ref.make<ReadonlyArray<string>>([])
      yield* latestMessages('t1').pipe(Stream.runDrain, Effect.provideService(KernelClient, recording({ opened, events: Stream.empty })))
      assert.deepStrictEqual(yield* Ref.get(opened), ['messages.watch {"thread":"t1","tail":1,"view":"outline"} {"replay":true}'])
    }),
  )

  it.effect('ask a reader to read again for the events that change its read, and never for one it ignores', () =>
    Effect.gen(function* () {
      const opened = yield* Ref.make<ReadonlyArray<string>>([])
      const readsOf = (changes: (event: MessagesEvent) => boolean) =>
        threadChanged({ thread: 't1', changes }).pipe(
          Stream.runCollect,
          Effect.provideService(KernelClient, recording({ opened, events: Stream.make(snapshot(0), snapshot(1)) })),
          whileTimePasses,
        )
      assert.isAbove((yield* readsOf(event => event.cursor > 0)).length, 0)
      assert.strictEqual((yield* readsOf(event => event.cursor > 1)).length, 0)
    }),
  )

  it.live('carry no message body, and what their readers look at: who wrote it and that it holds a review card', () =>
    Effect.gen(function* () {
      const kernel = yield* makeKernelWithBus([threadsPlugin])
      const thread = yield* createThread(kernel)
      // `reviewPartKind` of @notrecode/reviews: the card's reader finds the part by this kind.
      const card: MessagePart = { _tag: 'Extension', kind: 'review.card', data: { reviewId: 'r1', status: 'open', round: 1 } }
      const parts: ReadonlyArray<MessagePart> = [
        { _tag: 'Text', text: 'small words' },
        { _tag: 'ToolResult', callId: 'call-1', output: 'x'.repeat(24_000), isError: false },
        card,
      ]
      const write = kernel.invoke(messagesSend, { thread: thread.id, parts }).pipe(withInvocation(agent))
      yield* write

      const whole = yield* watchMessages(kernel, { thread: thread.id, tail: 1 })
      const events = yield* Queue.unbounded<MessagesEvent>()
      yield* latestMessages(thread.id).pipe(
        Stream.runForEach(event => Queue.offer(events, event)),
        Effect.provideService(KernelClient, clientOf(kernel)),
        Effect.forkScoped,
      )
      const first = yield* Queue.take(events)
      yield* write
      const pairs = [
        { full: whole.first, sent: first },
        { full: yield* whole.next, sent: yield* Queue.take(events) },
      ]
      assert.deepStrictEqual(
        pairs.map(({ sent }) => sent._tag),
        ['Snapshot', 'Delta'],
      )
      for (const { full, sent } of pairs) {
        assert.isAbove(bytesOf(full), 24_000)
        assert.isBelow(bytesOf(sent), 1_000, 'no body travels a second time')
        const message = messageOf(sent)
        assert.strictEqual(message?.id, messageOf(full)?.id)
        assert.strictEqual(message?.author.kind, 'agent')
        assert.deepStrictEqual(message?.parts, [{ ...card, data: null }], 'the kind of the card, and no other part')
      }
    }).pipe(Effect.scoped, Effect.provide(database)),
  )
})
