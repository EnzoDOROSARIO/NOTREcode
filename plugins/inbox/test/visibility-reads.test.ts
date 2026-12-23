import { makeKernelWithBus } from '@notrecode/events-bus/testing'
import { assert, describe, it } from '@effect/vitest'
import { contribute, Verdict } from '@notrecode/kernel/contribution'
import { CurrentInvocation, withInvocation } from '@notrecode/kernel/invocation'
import { definePlugin } from '@notrecode/kernel/plugin'
import { runsPlugin } from '@notrecode/runs'
import { threadsPlugin } from '@notrecode/threads'
import { threadsGet, threadsMany } from '@notrecode/threads/contracts'
import { Effect, Ref } from 'effect'
import { SqlClient } from 'effect/sql'
import { TestClock } from 'effect/testing'
import { inboxArchive, inboxMarkRead, inboxMarkSeen, inboxSnooze, inboxThreadBadges } from '../src/contracts.ts'
import { inboxPlugin } from '../src/index.ts'
import { alice, aliceRef, countsInbox, createThread, database, listInbox, notify } from './harness.ts'

/** Counts the thread reads, hides `hidden` threads from alice as membership does, and can refuse the batch read. */
const fixture = Effect.gen(function* () {
  const reads = yield* Ref.make({ one: 0, many: 0 })
  const hidden = yield* Ref.make<ReadonlySet<string>>(new Set())
  const refuseBatch = yield* Ref.make(false)
  const plugin = definePlugin({
    id: 'fixture-thread-access',
    version: '1.0.0',
    setup: Effect.succeed([
      contribute(threadsGet).admit({
        name: 'count-and-hide-one',
        guard: input =>
          Effect.gen(function* () {
            yield* Ref.update(reads, count => ({ ...count, one: count.one + 1 }))
            const participant = (yield* CurrentInvocation).participant.id

            return participant === 'alice' && (yield* Ref.get(hidden)).has(input.thread) ? Verdict.deny('not shared') : Verdict.allow
          }),
      }),
      contribute(threadsMany).admit({
        name: 'count-many',
        guard: () =>
          Effect.gen(function* () {
            yield* Ref.update(reads, count => ({ ...count, many: count.many + 1 }))

            return (yield* Ref.get(refuseBatch)) ? Verdict.deny('one at a time') : Verdict.allow
          }),
      }),
      contribute(threadsMany).finalize({
        name: 'hide-many',
        band: 'policy',
        map: output => Effect.map(Ref.get(hidden), ids => ({ ...output, threads: output.threads.filter(thread => !ids.has(thread.id)) })),
      }),
    ]),
  })

  return { reads, hidden, refuseBatch, plugin }
})

const plugins = [threadsPlugin, runsPlugin(), inboxPlugin]

describe('inbox thread access', () => {
  it.effect('reads the threads of a long inbox in batches, never one by one', () =>
    Effect.gen(function* () {
      const { reads, plugin } = yield* fixture
      const kernel = yield* makeKernelWithBus([...plugins, plugin])
      for (let index = 0; index < 101; index++) {
        const thread = yield* createThread(kernel, { title: `Thread ${String(index)}` })
        yield* notify(kernel, { participant: aliceRef, thread: thread.id, title: `Done ${String(index)}`, body: 'done' })
      }

      yield* Ref.set(reads, { one: 0, many: 0 })
      assert.strictEqual((yield* countsInbox(kernel)).unread, 101)
      assert.deepStrictEqual(yield* Ref.get(reads), { one: 0, many: 2 })

      yield* Ref.set(reads, { one: 0, many: 0 })
      const badges = yield* kernel.invoke(inboxThreadBadges, {}).pipe(withInvocation(alice))
      assert.strictEqual(badges.threads.length, 101)
      assert.deepStrictEqual(yield* Ref.get(reads), { one: 0, many: 2 })
    }).pipe(Effect.provide(database)),
  )

  it.effect('a hidden or deleted thread’s rows stay out, also when the batch read is refused', () =>
    Effect.gen(function* () {
      const { hidden, refuseBatch, plugin } = yield* fixture
      const kernel = yield* makeKernelWithBus([...plugins, plugin])
      const open = yield* createThread(kernel, { title: 'Open' })
      const secret = yield* createThread(kernel, { title: 'Secret' })
      yield* notify(kernel, { participant: aliceRef, thread: open.id, title: 'open', body: 'x' })
      yield* notify(kernel, { participant: aliceRef, thread: secret.id, title: 'secret', body: 'x' })
      yield* notify(kernel, { participant: aliceRef, title: 'no thread', body: 'x' })
      yield* Ref.set(hidden, new Set([secret.id]))
      for (const refused of [false, true]) {
        yield* Ref.set(refuseBatch, refused)
        const titles = (yield* listInbox(kernel, { status: 'all' })).items.map(item => item.title)
        assert.deepStrictEqual(titles.toSorted(), ['no thread', 'open'])
        assert.strictEqual((yield* countsInbox(kernel)).unread, 2)
      }
    }).pipe(Effect.provide(database)),
  )

  it.effect('counts equal the rows of the whole inbox in every mix of read, seen, archived, snoozed and expired', () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient
      const kernel = yield* makeKernelWithBus(plugins)
      const thread = yield* createThread(kernel)
      const ids: Array<string> = []
      // Every combination once: 2 × 2 × 2 × 3 × 3.
      for (let mix = 0; mix < 72; mix++) {
        const { id } = yield* notify(kernel, {
          participant: aliceRef,
          thread: thread.id,
          title: `Row ${String(mix)}`,
          body: 'x',
        })
        ids.push(id)
        const expiry = Math.floor(mix / 24)
        if (expiry > 0) yield* sql`UPDATE inbox_items SET expires_at = ${expiry === 1 ? 5_000 : 50_000} WHERE id = ${id}`
      }
      const chosen = (keep: (mix: number) => boolean) => {
        const [first = '', ...rest] = ids.filter((_, mix) => keep(mix))

        return [first, ...rest] as const
      }
      const snoozed = (mix: number) => Math.floor(mix / 8) % 3
      yield* Effect.all([
        kernel.invoke(inboxMarkRead, { ids: chosen(mix => mix % 2 === 1) }),
        kernel.invoke(inboxMarkSeen, { ids: chosen(mix => Math.floor(mix / 2) % 2 === 1) }),
        kernel.invoke(inboxSnooze, { ids: chosen(mix => snoozed(mix) === 1), snooze: { _tag: 'Until', at: 5_000 } }),
        kernel.invoke(inboxSnooze, { ids: chosen(mix => snoozed(mix) === 2), snooze: { _tag: 'Until', at: 50_000 } }),
        kernel.invoke(inboxArchive, { ids: chosen(mix => Math.floor(mix / 4) % 2 === 1) }),
      ]).pipe(withInvocation(alice))

      for (const passed of [0, 10_000, 100_000]) {
        yield* TestClock.setTime(passed)
        const all = (yield* listInbox(kernel, { status: 'all', limit: 100 })).items
        assert.strictEqual(all.length, 72)
        const live = all.filter(item => item.archivedAt === null && item.snooze === null && item.resolvedAt === null)
        const counts = yield* countsInbox(kernel)
        assert.strictEqual(counts.unread, live.filter(item => item.status === 'unread').length)
        assert.strictEqual(counts.unseen, live.filter(item => item.seenAt === null).length)
      }
    }).pipe(Effect.provide(database)),
  )
})
