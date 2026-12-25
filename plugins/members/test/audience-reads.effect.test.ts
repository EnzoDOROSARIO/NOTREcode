// @vitest-environment happy-dom
import { Component } from '@effect/ui'
import { HtmlPlay } from '@effect/ui/html/testing'
import { TestHost } from '@effect/ui/testing'
import { assert, describe, it } from '@effect/vitest'
import { IslandParams } from '@notrecode/web-plugin'
import { KernelClient } from '@notrecode/web-plugin/client'
import { Effect, Layer, Queue, Schema, Stream } from 'effect'
import { type ThreadAccess, threadsAccess } from '../src/contracts.ts'
import { HeaderAudience } from '../src/ui/audience-badge.ts'
import { ComposerAudience } from '../src/ui/composer-audience.ts'

/**
 * 2026-12-25: one opened thread asked `threads.access` four times. The composer's line and the header's badge appear up
 * to two seconds after the thread view, too late for a read still in flight, so each accepts the answer the page has.
 */

const access: ThreadAccess = {
  thread: 't1',
  org: null,
  visibility: 'shared',
  approvals: 'everyone',
  createdBy: 'alice',
  grants: [],
  rights: ['read'],
  enforced: false,
}

/** Offers the options of each `threads.access` the views send. */
const recording = (seen: Queue.Queue<string>): KernelClient['Service'] => ({
  participant: { id: 'alice', kind: 'human' },
  invoke: (operation, _input, options) => {
    const reads = operation.id === threadsAccess.id
    return (reads ? Queue.offer(seen, JSON.stringify(options ?? null)) : Effect.void).pipe(
      Effect.andThen(Schema.decodeUnknownEffect(operation.output)(reads ? access : { messages: [], next: null })),
      Effect.orDie,
    )
  },
  invokeById: operation => Effect.die(`no ${operation} in this test`),
  stream: operation => Stream.die(`no ${operation.id} in this test`),
  generations: Stream.empty,
  status: Stream.empty,
  nextAttempt: Stream.empty,
  retryNow: Effect.void,
  protocol: Effect.succeed(2),
  backlog: Effect.succeed({ streams: 0, queued: 0 }),
})

const params = Layer.succeed(IslandParams, IslandParams.of({ threadId: 't1' }))

describe('who a thread reaches, as its views appear', () => {
  it.effect('is one answer for the header and the composer', () =>
    Effect.gen(function* () {
      const seen = yield* Queue.unbounded<string>()
      const provided = [Effect.provide(TestHost.layer()), Effect.provideService(KernelClient, recording(seen))] as const
      yield* HtmlPlay.make(HeaderAudience.pipe(Component.provide([params])), {}).pipe(...provided)
      assert.strictEqual(yield* Queue.take(seen), '{"maxAge":10000}')
      yield* HtmlPlay.make(ComposerAudience.pipe(Component.provide([params])), {}).pipe(...provided)
      assert.strictEqual(yield* Queue.take(seen), '{"maxAge":10000}')
    }),
  )
})
