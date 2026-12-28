// @vitest-environment happy-dom
import { HtmlScene } from '@effect/ui/html/testing'
import { Subscription } from '@effect/ui'
import { Locator } from '@effect/ui/testing'
import { assert, describe, it } from '@effect/vitest'
import type { StatusItem } from '@notrecode/runtime-contracts/ui'
import type { ConnectionStatus } from '@notrecode/transport/client'
import { Effect, Fiber, Latch, Queue, Ref, Stream, SubscriptionRef } from 'effect'
import { TestClock } from 'effect/testing'
import { KernelClient } from '../src/client.ts'
import { FocusedThread } from '../src/focused-thread.ts'
import { hoverIntent } from '../src/hover-intent.ts'
import { IslandEvents } from '../src/island.ts'
import { StatusItemAnswers, StatusItemMessage, statusItemComponent } from '../src/status-item.ts'
import { WaitingLine } from '../src/waiting-line.ts'

/** A plugin's status item on the web status bar (additions A7): its text from its query, a press its page command. */

const item: StatusItem = {
  _tag: 'StatusItem',
  plugin: 'watchtower',
  id: 'new',
  title: 'Watchtower',
  query: { operation: 'watchtower.diff', field: 'newCommits' },
  label: ['Watchtower · {count} new'],
  command: { command: 'page.panel.open', input: { kind: 'watchtower' } },
}

describe('a status item on the web status bar', () => {
  it.effect('draws nothing until its query answers a text, then the text, and a press runs its page command', () =>
    Effect.gen(function* () {
      const s = yield* HtmlScene.make(statusItemComponent(item), {})
      s.expect(Locator.attr('data-status-item'))
        .toBeAbsent()
        .subscription('answers', StatusItemMessage.Answered({ text: 'Watchtower · 3 new', rows: [] }))
        .expect(Locator.attr('data-status-item', 'watchtower.new'))
        .toHaveText('Watchtower · 3 new')
        .click(Locator.attr('data-status-item', 'watchtower.new'))
        .emitted(IslandEvents.RunCommand({ command: 'panel.open', input: { kind: 'watchtower' } }))
        .subscription('answers', StatusItemMessage.Answered({ text: null, rows: [] }))
        .expect(Locator.attr('data-status-item'))
        .toBeAbsent()
    }),
  )

  it.effect('is plain text, not a button, when it runs nothing, and carries its tone', () =>
    Effect.gen(function* () {
      const { command: _command, ...silent } = item
      const s = yield* HtmlScene.make(statusItemComponent({ ...silent, tone: 'warning' }), {})
      s.subscription('answers', StatusItemMessage.Answered({ text: '⎇ main', rows: [] }))
        .expect(Locator.tag('button'))
        .toBeAbsent()
        .expect(Locator.attr('data-status-item', 'watchtower.new'))
        .toHaveAttribute('data-tone', 'warning')
    }),
  )

  it.effect('opens a hover card listing the rows its answer names, once the pointer rests on it', () =>
    Effect.gen(function* () {
      yield* hoverIntent.loadPreviewCard
      const s = yield* HtmlScene.make(statusItemComponent({ ...item, lines: 'lines' }), {})
      s.subscription('answers', StatusItemMessage.Answered({ text: '2 running', rows: ['thread “Fix rail” running · 2m', 'thread “Docs” waiting · 5m'] }))
        .fire(Locator.attr('data-status-item', 'watchtower.new'), 'mouseenter')
        .expect(Locator.attr('data-status-card'))
        .toBeAbsent()
        .subscription(Subscription.keyOf('status-card-rest', 'card'), StatusItemMessage.Rested())
        .expect(Locator.attr('data-status-card', 'watchtower.new'))
        .toExist()
        .expect(Locator.attr('data-status-card-row'))
        .toHaveCount(2)
        .fire(Locator.attr('data-status-item', 'watchtower.new'), 'mouseleave')
        .subscription(Subscription.keyOf('status-card-linger', 'card'), StatusItemMessage.ClosedCard())
        .expect(Locator.attr('data-status-card'))
        .toBeAbsent()
    }),
  )
})

/** The status item's kernel client: each read it sends is recorded with its input, and answers once `gate` opens. */
const kernelWith = (gate: Latch.Latch) =>
  Effect.gen(function* () {
    const reads = yield* Ref.make<ReadonlyArray<{ readonly operation: string; readonly input: unknown }>>([])
    const opens = yield* Ref.make(0)
    const status = yield* SubscriptionRef.make<ConnectionStatus>('connected')
    const client = KernelClient.of({
      participant: { id: 'alice', kind: 'human' },
      invoke: () => Effect.die('a declared query reads by id'),
      invokeById: (operation, input) =>
        Ref.update(reads, list => [...list, { operation, input }]).pipe(
          Effect.andThen(gate.await),
          Effect.as({ newCommits: 3 }),
        ),
      stream: () => Stream.unwrap(Ref.update(opens, n => n + 1).pipe(Effect.as(Stream.never))),
      generations: Stream.empty,
      status: SubscriptionRef.changes(status),
      nextAttempt: Stream.empty,
      retryNow: Effect.void,
      protocol: Effect.succeed(2),
      backlog: Effect.succeed({ streams: 0, queued: 0 }),
    })
    // The page shows its thread already, so nothing waits in line.
    yield* WaitingLine.of(client).noThread

    return { client, reads, opens }
  })

/** Lets every fiber that can run do so, the clock moves a second, then every fiber that can run does so again. */
const settle = Effect.repeat(Effect.yieldNow, { times: 50 }).pipe(
  Effect.andThen(TestClock.adjust('1 second')),
  Effect.andThen(Effect.repeat(Effect.yieldNow, { times: 50 })),
)

/**
 * Runs `answers` while the focused thread moves through `focuses`, each change settled before the next. Answers wait on
 * `gate`, which opens only after the last change, so an answer still on its way at a change is drawn after it. Returns the
 * reads sent before the gate opened, and the messages drawn after.
 */
const followed = Effect.fn('followed')(function* (answers: StatusItem, focuses: ReadonlyArray<string>, gate: Latch.Latch) {
  const { client, reads, opens } = yield* kernelWith(gate)
  const focus = yield* Queue.unbounded<string>()
  const messages = yield* Ref.make<ReadonlyArray<{ readonly _tag: string; readonly text?: string | null }>>([])
  const answering = yield* StatusItemAnswers.of(answers).pipe(
    Stream.runForEach(message => Ref.update(messages, list => [...list, message])),
    Effect.provideService(KernelClient, client),
    Effect.provideService(FocusedThread, { current: () => '', changes: Stream.fromQueue(focus) }),
    Effect.forkChild,
  )
  for (const thread of focuses) {
    yield* Queue.offer(focus, thread)
    yield* settle
  }
  const sent = yield* Ref.get(reads)
  const opened = yield* Ref.get(opens)
  yield* gate.open
  yield* settle
  const drawn = yield* Ref.get(messages)
  yield* Fiber.interrupt(answering)

  return { sent, drawn, opened }
})

describe('a status item while the focused thread changes', () => {
  const watchtower: StatusItem = {
    _tag: 'StatusItem',
    plugin: 'watchtower',
    id: 'new',
    title: 'Watchtower',
    query: { operation: 'watchtower.diff', field: 'newCommits', watch: 'watchtower.watch', watchSnapshot: false },
    label: ['Watchtower · {count} new'],
  }
  const threaded: StatusItem = {
    ...watchtower,
    query: { operation: 'threads.get', input: { thread: '{threadId}' }, watch: 'threads.watch', watchSnapshot: false },
  }
  const withoutThread: StatusItem = { ...threaded, query: { ...threaded.query, withoutThread: { all: true } } }

  it.effect('an item whose input names no thread keeps its one query while the thread changes', () =>
    Effect.gen(function* () {
      const gate = yield* Latch.make(false)
      const { sent, drawn, opened } = yield* followed(watchtower, ['thread-a', 'thread-b'], gate)
      assert.strictEqual(opened, 1, 'the watch opens once for both threads')
      assert.deepStrictEqual(
        sent.map(read => read.operation),
        ['watchtower.diff'],
        'one query for both threads, sent before the first answer came back',
      )
      assert.isTrue(
        drawn.some(message => message._tag === 'Answered' && message.text === 'Watchtower · 3 new'),
        'the answer that arrives after the change is drawn',
      )
    }),
  )

  it.effect('an item whose input names the thread asks again with each thread it moves to', () =>
    Effect.gen(function* () {
      const open = yield* Latch.make(true)
      const { sent } = yield* followed(threaded, ['thread-a', 'thread-b'], open)
      assert.deepStrictEqual(
        sent.map(read => read.input),
        [{ thread: 'thread-a' }, { thread: 'thread-b' }],
      )
    }),
  )

  it.effect('an item with a without-thread input sends it when no thread is focused', () =>
    Effect.gen(function* () {
      const open = yield* Latch.make(true)
      const { sent } = yield* followed(withoutThread, ['thread-a', ''], open)
      assert.deepStrictEqual(
        sent.map(read => read.input),
        [{ thread: 'thread-a' }, { all: true }],
      )
    }),
  )

  it.effect('an item that names the thread and declares no without-thread input draws nothing when no thread is focused', () =>
    Effect.gen(function* () {
      const open = yield* Latch.make(true)
      const { sent, drawn } = yield* followed(threaded, ['thread-a', ''], open)
      assert.deepStrictEqual(
        sent.map(read => read.input),
        [{ thread: 'thread-a' }],
      )
      assert.strictEqual(drawn.at(-1)?.text, null, 'the last message clears the item')
    }),
  )
})
