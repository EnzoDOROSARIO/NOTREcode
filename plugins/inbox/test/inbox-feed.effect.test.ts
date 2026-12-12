import { assert, describe, it } from '@effect/vitest'
import { KernelClient } from '@notrecode/web-plugin/client'
import { Effect, Ref, Schema, Stream } from 'effect'
import { type AttentionItem, InboxEvent } from '../src/contracts.ts'
import { threadInbox, unreadInbox } from '../src/ui/inbox-feed.ts'

/**
 * The page's inbox islands follow one feed (plans/work/web-load-and-fetch.md L4): the bell, the Notifications panel and
 * each thread row's badge ask the same `inbox.watch` input, so the transport client shares one server stream for them
 * all. Before, the panel asked `{ status: 'unread' }` and each row `{ status: 'unread', thread }`: a page with two rows
 * opened four.
 */

const item = (id: string, thread: string): AttentionItem => ({
  id,
  participant: { id: 'local', kind: 'human', installation: null },
  thread,
  runId: null,
  kind: 'notification',
  needsYou: false,
  title: 'Dev server',
  body: 'ready',
  url: null,
  source: { kind: 'process', id: 'dev-server' },
  status: 'unread',
  createdAt: 1,
  updatedAt: 1,
})

const events: ReadonlyArray<InboxEvent> = [
  { _tag: 'Snapshot', items: [item('i1', 't1'), item('i2', 't2')], cursor: 1 },
  { _tag: 'Upserted', item: item('i3', 't2'), cursor: 2 },
  { _tag: 'Upserted', item: item('i4', 't1'), cursor: 3 },
  { _tag: 'Removed', id: 'i1', cursor: 4 },
]

/** Records the input of every stream an island opens and answers it with `events`. */
const recording = (opened: Ref.Ref<ReadonlyArray<string>>): KernelClient['Service'] => ({
  participant: { id: 'local', kind: 'human' },
  invoke: operation => Effect.die(`no ${operation.id} in this test`),
  invokeById: operation => Effect.die(`no ${operation} in this test`),
  stream: (operation, input) =>
    Stream.unwrap(
      Effect.as(
        Ref.update(opened, all => [...all, `${operation.id} ${JSON.stringify(input)}`]),
        Stream.fromIterable(events).pipe(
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

const idsOf = (event: InboxEvent) =>
  event._tag === 'Snapshot' ? event.items.map(row => row.id) : event._tag === 'Removed' ? [`-${event.id}`] : [event.item.id]

describe("the page's inbox feed", () => {
  it.effect('the bell, the panel and every row badge ask one inbox.watch input; a row keeps its own thread', () =>
    Effect.gen(function* () {
      const opened = yield* Ref.make<ReadonlyArray<string>>([])
      const collect = <A, E>(stream: Stream.Stream<A, E, KernelClient>) =>
        Stream.runCollect(stream).pipe(Effect.map(Array.from<A>), Effect.provideService(KernelClient, recording(opened)))
      const [bell, panel, first, second] = yield* Effect.all([
        collect(unreadInbox),
        collect(unreadInbox),
        collect(threadInbox('t1')),
        collect(threadInbox('t2')),
      ])
      assert.strictEqual(bell.length, 4)
      assert.strictEqual(panel.length, 4)
      assert.deepStrictEqual(first.map(idsOf), [['i1'], ['i4'], ['-i1']])
      assert.deepStrictEqual(second.map(idsOf), [['i2'], ['i3'], ['-i1']], 'a removal names no thread; a badge without the id ignores it')
      assert.deepStrictEqual(new Set(yield* Ref.get(opened)), new Set(['inbox.watch {}']))
    }),
  )
})
