// @vitest-environment happy-dom
import { Component } from '@effect/ui'
import { BrowserHost } from '@effect/ui/html'
import { assert, describe, it } from '@effect/vitest'
import { PageTime } from '@notrecode/kernel-test/page-time'
import type { ConnectionStatus } from '@notrecode/transport/client'
import { IslandParams } from '@notrecode/web-plugin'
import { KernelClient } from '@notrecode/web-plugin/client'
import { Effect, Layer, Queue, Schema, Stream, SubscriptionRef } from 'effect'
import { processesList } from '../src/contracts.ts'
import { ProcessRows } from '../src/ui/process-rows.ts'
import { Processes } from '../src/ui/processes.ts'

/**
 * The process rows above the composer and the Processes panel mounted in a page, while processes keep changing. Each
 * change used to restart the read in flight, so a list that takes longer than the pause between two changes never came.
 */

const takes = '300 millis'
const counted: string = processesList.id

/** One running process, started once per change: its name carries how many changes the server had when it was read. */
const answerTo = (id: string, changes: number) =>
  id === processesList.id
    ? [
        {
          name: `dev-${changes}`,
          command: `vite --port ${changes}`,
          cwd: '/p/notrecode',
          thread: 't1',
          env: {},
          ports: {},
          restart: { policy: 'never', maxRestarts: 3 },
          status: 'running',
          pid: 4242,
          exitCode: null,
          restarts: 0,
          startedAt: 0,
          updatedAt: 0,
          log: '/p/dev.log',
          note: null,
          terminal: false,
        },
      ]
    : {}

const server = () =>
  Effect.gen(function* () {
    const events = yield* Queue.unbounded<object>()
    // As the server's watch: where things stand, as soon as it opens.
    yield* Queue.offer(events, { at: 0 })
    const status = yield* SubscriptionRef.make<ConnectionStatus>('connected')
    const seen = { changes: 0, asked: 0, answered: 0 }
    const client = KernelClient.of({
      participant: { id: 'alice', kind: 'human' },
      invoke: operation =>
        Effect.gen(function* () {
          const answer = answerTo(operation.id, seen.changes)
          if (operation.id === counted) {
            seen.asked += 1
            yield* Effect.delay(
              Effect.sync(() => {
                seen.answered += 1
              }),
              takes,
            )
          }

          return yield* Schema.decodeUnknownEffect(operation.output)(answer).pipe(Effect.orDie)
        }),
      invokeById: () => Effect.succeed({}),
      stream: operation => Stream.fromQueue(events).pipe(Stream.mapEffect(event => Schema.decodeUnknownEffect(operation.output)(event).pipe(Effect.orDie))),
      generations: Stream.empty,
      status: SubscriptionRef.changes(status),
      nextAttempt: Stream.empty,
      retryNow: Effect.void,
      protocol: Effect.succeed(2),
      backlog: Effect.succeed({ streams: 0, queued: 0 }),
    })
    const element = yield* Effect.acquireRelease(
      Effect.sync(() => document.body.appendChild(document.createElement('div'))),
      created => Effect.sync(() => created.remove()),
    )

    return {
      seen,
      status,
      client,
      element,
      change: Effect.suspend(() => {
        seen.changes += 1
        return Queue.offer(events, { at: seen.changes })
      }),
    }
  })

/** How many changes the list on screen knows of, or -1 while it draws no process. */
const drawnOf = (attribute: string) => (page: { readonly element: HTMLElement }) =>
  Number(page.element.querySelector(`[${attribute}^="dev-"]`)?.getAttribute(attribute)?.slice('dev-'.length) ?? -1)

const params = Component.provide(Layer.succeed(IslandParams, IslandParams.of({ threadId: 't1' })))

const rowsPage = Effect.gen(function* () {
  const page = yield* server()
  yield* BrowserHost.mountEffect(ProcessRows.pipe(params), {}, page.element, { head: false }).pipe(
    Effect.provideService(KernelClient, page.client),
    PageTime.mounted,
  )
  yield* PageTime.pass(1_000)

  return page
})

const panelPage = Effect.gen(function* () {
  const page = yield* server()
  yield* BrowserHost.mountEffect(Processes.pipe(params), {}, page.element, { head: false }).pipe(
    Effect.provideService(KernelClient, page.client),
    PageTime.mounted,
  )
  yield* PageTime.pass(1_000)

  return page
})

const inRows = drawnOf('data-process-row')
const inPanel = drawnOf('data-process')

describe('the process rows in a page', () => {
  it.effect('are read once as the page opens, not again for the first word of the watch', () =>
    Effect.gen(function* () {
      const page = yield* rowsPage
      yield* PageTime.pass(5_000)
      assert.strictEqual(page.seen.asked, 1)
    }).pipe(Effect.scoped),
  )

  it.effect('show newer processes while changes never stop, and the last one after them', () =>
    Effect.gen(function* () {
      const page = yield* rowsPage
      yield* Effect.repeat(Effect.andThen(page.change, PageTime.pass(200)), { times: 49 })
      const during = `${inRows(page)} after ${page.seen.changes} changes in 10 s; ${page.seen.asked} reads asked, ${page.seen.answered} answered`
      assert.isAtLeast(inRows(page), 45, during)
      assert.isAtMost(page.seen.asked, 24, during)
      assert.isAtLeast(page.seen.answered, page.seen.asked - 1, during)
      yield* PageTime.pass(2300)
      assert.strictEqual(inRows(page), 50, during)
    }).pipe(Effect.scoped),
  )

  it.effect('read once the connection is back, for what changed during the cut', () =>
    Effect.gen(function* () {
      const page = yield* rowsPage
      const before = page.seen.asked
      page.seen.changes = 7
      yield* SubscriptionRef.set(page.status, 'reconnecting')
      yield* PageTime.pass(1_000)
      yield* SubscriptionRef.set(page.status, 'connected')
      yield* PageTime.pass(1_000)
      assert.deepStrictEqual([page.seen.asked - before, inRows(page)], [1, 7])
    }).pipe(Effect.scoped),
  )
})

describe('the Processes panel in a page', () => {
  it.effect('reads once as it opens, not again for the first word of the watch', () =>
    Effect.gen(function* () {
      const page = yield* panelPage
      yield* PageTime.pass(5_000)
      assert.strictEqual(page.seen.asked, 1)
    }).pipe(Effect.scoped),
  )

  it.effect('shows newer processes while changes never stop, and the last one after them', () =>
    Effect.gen(function* () {
      const page = yield* panelPage
      yield* Effect.repeat(Effect.andThen(page.change, PageTime.pass(200)), { times: 49 })
      const during = `${inPanel(page)} after ${page.seen.changes} changes in 10 s; ${page.seen.asked} reads asked, ${page.seen.answered} answered`
      assert.isAtLeast(inPanel(page), 45, during)
      assert.isAtMost(page.seen.asked, 24, during)
      assert.isAtLeast(page.seen.answered, page.seen.asked - 1, during)
      yield* PageTime.pass(2300)
      assert.strictEqual(inPanel(page), 50, during)
    }).pipe(Effect.scoped),
  )

  it.effect('reads once the connection is back, for what changed during the cut', () =>
    Effect.gen(function* () {
      const page = yield* panelPage
      const before = page.seen.asked
      page.seen.changes = 7
      yield* SubscriptionRef.set(page.status, 'reconnecting')
      yield* PageTime.pass(1_000)
      yield* SubscriptionRef.set(page.status, 'connected')
      yield* PageTime.pass(1_000)
      assert.deepStrictEqual([page.seen.asked - before, inPanel(page)], [1, 7])
    }).pipe(Effect.scoped),
  )
})
