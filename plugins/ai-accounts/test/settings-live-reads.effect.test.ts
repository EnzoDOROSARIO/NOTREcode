// @vitest-environment happy-dom
import { BrowserHost } from '@effect/ui/html'
import { assert, describe, it } from '@effect/vitest'
import { PageTime } from '@notrecode/kernel-test/page-time'
import type { ConnectionStatus } from '@notrecode/transport/client'
import { KernelClient } from '@notrecode/web-plugin/client'
import { Effect, Queue, Schema, Stream, SubscriptionRef } from 'effect'
import { accountsDetect, accountsList } from '../src/contracts.ts'
import { accountsImportFrom } from '../src/import-contracts.ts'
import { Accounts } from '../src/ui/settings-accounts.ts'

/**
 * Settings › Accounts mounted in a page, while accounts keep changing (a refresh writes one reading per account). Each
 * change used to restart the read in flight, so a list that takes longer than the pause between two changes never came.
 */

const takes = '300 millis'
const counted: string = accountsList.id

/** One signed-in account whose name carries how many changes the server had when it was read. */
const answerTo = (id: string, changes: number) => {
  if (id === accountsDetect.id) return { logins: [], pending: 0, adopted: 0, settled: true }
  if (id === accountsImportFrom.id)
    return { source: '', applied: false, rows: [], counts: { rows: 0, home: 0, secret: 0, skipped: 0, conflict: 0, imported: 0 }, hint: '' }

  return [
    {
      account: {
        id: 'work',
        kind: 'claude',
        displayName: `Work ${changes}`,
        host: 'local',
        profileDir: '/home/me/.claude',
        secret: null,
        provider: null,
        enabled: true,
        priority: 0,
        labels: [],
        allowExtraUsage: false,
        createdAt: 0,
      },
      auth: { account: 'work', state: 'authenticated', method: null, detail: '', checkedAt: 1 },
      readDueAt: null,
      quota: null,
    },
  ]
}

const server = () =>
  Effect.gen(function* () {
    const events = yield* Queue.unbounded<object>()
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
        return Queue.offer(events, { account: 'work', change: 'state' })
      }),
    }
  })

/** How many changes the account on screen knows of, or -1 while there is none. */
const drawn = (page: { readonly element: HTMLElement }) => Number(/Work (\d+)/u.exec(page.element.textContent)?.[1] ?? -1)

const settings = Effect.gen(function* () {
  const page = yield* server()
  yield* BrowserHost.mountEffect(Accounts, {}, page.element, { head: false }).pipe(Effect.provideService(KernelClient, page.client), PageTime.mounted)
  yield* PageTime.pass(1_000)

  return page
})

describe('Settings › Accounts in a page', () => {
  it.effect('shows newer accounts while changes never stop, and the last one after them', () =>
    Effect.gen(function* () {
      const page = yield* settings
      yield* Effect.repeat(Effect.andThen(page.change, PageTime.pass(200)), { times: 49 })
      const during = `${drawn(page)} after ${page.seen.changes} changes in 10 s; ${page.seen.asked} reads asked, ${page.seen.answered} answered`
      assert.isAtLeast(drawn(page), 45, during)
      assert.isAtMost(page.seen.asked, 24, during)
      assert.isAtLeast(page.seen.answered, page.seen.asked - 1, during)
      yield* PageTime.pass(2300)
      assert.strictEqual(drawn(page), 50, during)
    }).pipe(Effect.scoped),
  )

  it.effect('reads once the connection is back, for what changed during the cut', () =>
    Effect.gen(function* () {
      const page = yield* settings
      const before = page.seen.asked
      page.seen.changes = 7
      yield* SubscriptionRef.set(page.status, 'reconnecting')
      yield* PageTime.pass(1_000)
      yield* SubscriptionRef.set(page.status, 'connected')
      yield* PageTime.pass(1_000)
      assert.deepStrictEqual([page.seen.asked - before, drawn(page)], [1, 7])
    }).pipe(Effect.scoped),
  )
})
