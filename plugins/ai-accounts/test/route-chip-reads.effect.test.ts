// @vitest-environment happy-dom
import { Component } from '@effect/ui'
import { BrowserHost } from '@effect/ui/html'
import { assert, describe, it } from '@effect/vitest'
import { PageTime } from '@notrecode/kernel-test/page-time'
import { type Message, type MessagesEvent, type ThreadModel, threadsModel } from '@notrecode/threads/contracts'
import { IslandParams } from '@notrecode/web-plugin'
import { KernelClient } from '@notrecode/web-plugin/client'
import { Effect, Layer, Queue, Schema, Stream } from 'effect'
import { accountsList, accountsThread } from '../src/contracts.ts'
import { RouteChip } from '../src/ui/route-chip.ts'

/**
 * 2026-12-25: the chip read the model as it mounted and once more for the first word of the thread's watch, so every
 * thread opened asked `threads.model` and `accounts.thread` twice.
 */

const model: ThreadModel = {
  thread: 't1',
  current: { model: 'scripted/default', provider: 'scripted', effort: null },
  changes: [],
  parent: null,
  origin: 'own',
}

const page = Effect.gen(function* () {
  const events = yield* Queue.unbounded<MessagesEvent>()
  const asked: Array<string> = []
  const client = KernelClient.of({
    participant: { id: 'alice', kind: 'human' },
    invoke: operation =>
      Effect.suspend(() => {
        asked.push(operation.id)
        const answer = operation.id === threadsModel.id ? model : operation.id === accountsThread.id ? { accounts: [] } : []
        return Schema.decodeUnknownEffect(operation.output)(answer).pipe(Effect.orDie)
      }),
    invokeById: () => Effect.succeed({}),
    stream: operation => Stream.fromQueue(events).pipe(Stream.mapEffect(event => Schema.decodeUnknownEffect(operation.output)(event).pipe(Effect.orDie))),
    generations: Stream.empty,
    status: Stream.empty,
    nextAttempt: Stream.empty,
    retryNow: Effect.void,
    protocol: Effect.succeed(2),
    backlog: Effect.succeed({ streams: 0, queued: 0 }),
  })
  const element = yield* Effect.acquireRelease(
    Effect.sync(() => document.body.appendChild(document.createElement('div'))),
    created => Effect.sync(() => created.remove()),
  )
  yield* BrowserHost.mountEffect(RouteChip.pipe(Component.provide(Layer.succeed(IslandParams, IslandParams.of({ threadId: 't1' })))), {}, element, {
    head: false,
  }).pipe(Effect.provideService(KernelClient, client), PageTime.mounted)

  return { asked, element, says: (event: MessagesEvent) => Queue.offer(events, event) }
})

const answer: Message = {
  id: 'm2',
  thread: 't1',
  seq: 2,
  author: { id: 'agent', kind: 'agent', installation: 'local' },
  onBehalfOf: null,
  correlationId: 'c1',
  parts: [],
  at: 2,
}

describe('the reads of the route chip', () => {
  it.effect('are one as the thread opens, also when its newest message is an answer, and one more for the next answer', () =>
    Effect.gen(function* () {
      const opened = yield* page
      yield* PageTime.pass(500)
      yield* opened.says({ _tag: 'Snapshot', thread: 't1', messages: [{ ...answer, id: 'm1', seq: 1 }], cursor: 1 })
      yield* PageTime.pass(5_000)
      const reads = () => [threadsModel.id, accountsThread.id].map(id => opened.asked.filter(each => each === id).length)
      assert.deepStrictEqual(reads(), [1, 1])
      assert.isNotNull(opened.element.querySelector('[data-route-chip="scripted/default"]'))
      yield* opened.says({ _tag: 'Delta', message: answer, cursor: 2 })
      yield* PageTime.pass(5_000)
      assert.deepStrictEqual(reads(), [2, 2])
      assert.notInclude(opened.asked, accountsList.id, 'no routed account needs a display name')
    }).pipe(Effect.scoped),
  )
})
