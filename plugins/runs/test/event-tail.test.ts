import { assert, describe, it } from '@effect/vitest'
import { makeKernel } from '@notrecode/kernel/kernel'
import type { Plugin } from '@notrecode/kernel/plugin'
import { migrate } from '@notrecode/storage'
import { SqlitePlatform } from '@notrecode/storage/platform-sqlite'
import { Effect, Fiber, Layer, Stream, Tracer } from 'effect'
import { makeEventTail } from '../src/event-tail.ts'
import { runsPlugin, runsStart, runsWatch } from '../src/index.ts'
import { makeJournal, migrations } from '../src/journal.ts'
import { linesPlugin, platform, scratch, type Services } from './fixtures.ts'

/** A journal on a scratch file whose writes move a tail, and how many times that tail read it. */
const tailed = Effect.gen(function* () {
  const { db } = yield* scratch
  const context = yield* Layer.build(SqlitePlatform.node({ filename: db }))
  const tail = makeEventTail()
  const journal = yield* migrate({ plugin: 'runs', migrations }).pipe(
    Effect.andThen(makeJournal({ onEvent: tail.moved, onSignal: Effect.void })),
    Effect.provideContext(context),
  )
  let reads = 0
  const counted: typeof journal = {
    ...journal,
    events: filter => Effect.suspend(() => (reads++, journal.events(filter))),
  }
  const write = (runId: string, name: string) => journal.appendEvent(runId, { _tag: 'Activity', name, idempotencyKey: name, status: 'started', error: null })
  const names = (options: { readonly after: number; readonly runId?: string; readonly limit?: number }) =>
    Effect.map(tail.read(counted, { limit: 256, ...options }), page => ({
      names: page.rows.map(row => (row.body._tag === 'Activity' ? row.body.name : row.body._tag)),
      next: page.next,
    }))

  return { write, names, reads: () => reads, moved: tail.moved }
})

describe('event tail', () => {
  it.effect('many watchers of new events read the journal once', () =>
    Effect.gen(function* () {
      const { write, names, reads } = yield* tailed
      const start = (yield* names({ after: 0 })).next
      const before = reads()
      yield* write('a', 'one')
      yield* write('b', 'two')
      const seen = yield* Effect.forEach(Array.from({ length: 20 }), () => names({ after: start }), { concurrency: 'unbounded' })
      for (const page of seen) assert.deepStrictEqual(page.names, ['one', 'two'])
      // Each then looks again and finds nothing more: that costs no read either.
      const next = seen[0]?.next ?? 0
      assert.deepStrictEqual(yield* names({ after: next }), { names: [], next })
      assert.strictEqual(reads() - before, 1)
    }).pipe(Effect.scoped, Effect.provide(platform)),
  )

  it.effect("one run's watcher gets its own events and moves past the others", () =>
    Effect.gen(function* () {
      const { write, names } = yield* tailed
      const start = (yield* names({ after: 0 })).next
      yield* write('a', 'one')
      yield* write('b', 'two')
      const mine = yield* names({ after: start, runId: 'a' })
      assert.deepStrictEqual(mine.names, ['one'])
      assert.strictEqual(mine.next, (yield* names({ after: start })).next)
    }).pipe(Effect.scoped, Effect.provide(platform)),
  )

  it.effect('a watcher behind the tail reads every event once, page by page, then joins it', () =>
    Effect.gen(function* () {
      const { write, names } = yield* tailed
      // Written before the first read, so the tail starts after them.
      const written = Array.from({ length: 5 }, (_, index) => `event ${index}`)
      for (const name of written) yield* write('a', name)
      const seen: Array<string> = []
      let after = 0
      for (let turn = 0; turn < 4; turn++) {
        const page = yield* names({ after, limit: 2 })
        seen.push(...page.names)
        after = page.next
      }
      assert.deepStrictEqual(seen, written)
      yield* write('a', 'new')
      assert.deepStrictEqual((yield* names({ after, limit: 2 })).names, ['new'])
    }).pipe(Effect.scoped, Effect.provide(platform)),
  )

  it.effect('more events than one catch-up holds are still read by a watcher that waited', () =>
    Effect.gen(function* () {
      const { write, names } = yield* tailed
      let after = (yield* names({ after: 0 })).next
      const written = Array.from({ length: 300 }, (_, index) => `event ${index}`)
      for (const name of written) yield* write('a', name)
      const seen: Array<string> = []
      for (let turn = 0; turn < 3; turn++) {
        const page = yield* names({ after })
        seen.push(...page.names)
        after = page.next
      }
      assert.deepStrictEqual(seen, written)
    }).pipe(Effect.scoped, Effect.provide(platform)),
  )
})

describe('runs.watch', () => {
  // 20 agents at work made 22,721 reads of `run_events` in 30 s: every watcher read every event itself, then once more.
  it.effect('ten watchers all see a run end, and together read each event about once', () =>
    Effect.gen(function* () {
      const { db, file } = yield* scratch
      const context = yield* Layer.build(SqlitePlatform.node({ filename: db }))
      const plugins: ReadonlyArray<Plugin<Services>> = [runsPlugin({ pollInterval: '1 hour' }), linesPlugin()]
      const kernel = yield* makeKernel(plugins).pipe(Effect.provideContext(context))
      let reads = 0
      const counting = Tracer.make({
        span: options => {
          const span = new Tracer.NativeSpan(options)
          const attribute = span.attribute.bind(span)
          span.attribute = (key, value) => {
            if (key === 'db.query.text' && typeof value === 'string' && value.includes('FROM run_events WHERE seq >')) reads++
            attribute(key, value)
          }
          return span
        },
      })
      const last = 'line:line 19'
      const watchers = yield* Effect.forEach(Array.from({ length: 10 }), () =>
        Effect.forkChild(
          kernel.stream(runsWatch, {}).pipe(
            Stream.takeUntil(entry => entry.event._tag === 'Activity' && entry.event.name === last && entry.event.status === 'committed'),
            Stream.map(entry => entry.cursor),
            Stream.runCollect,
            Effect.provideService(Tracer.Tracer, counting),
          ),
        ),
      )
      const lines = Array.from({ length: 20 }, (_, index) => `line ${index}`)
      yield* kernel.invoke(runsStart, { kind: 'fixture.lines', input: { path: file, lines }, runId: 'watched' })
      const seen = yield* Effect.forEach(watchers, Fiber.join)
      const [first = []] = seen
      assert.isAtLeast(first.length, 40)
      for (const cursors of seen) assert.deepStrictEqual(cursors, first)
      // A read per event, and each watcher's own first one.
      assert.isAtMost(reads, first.length * 2 + watchers.length)
    }).pipe(Effect.scoped, Effect.provide(platform)),
  )
})
