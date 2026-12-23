import { makeKernelWithBus } from '@notrecode/events-bus/testing'
import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { contribute } from '@notrecode/kernel/contribution'
import { CurrentInvocation, withInvocation } from '@notrecode/kernel/invocation'
import { type KernelShape } from '@notrecode/kernel/kernel-service'
import { definePlugin, type Plugin } from '@notrecode/kernel/plugin'
import { human } from '@notrecode/kernel-test/invocation'
import { SqlitePlatform } from '@notrecode/storage/platform-sqlite'
import { threadsPlugin } from '@notrecode/threads'
import { Effect, FileSystem, Path, Queue } from 'effect'
import { TestClock } from 'effect/testing'
import { type SessionsSettings, sessionsIndex, sessionsSearch, sessionsSources } from '../src/contracts.ts'
import { sessionsPlugin } from '../src/index.ts'
import { writeClaudeSession, writeFixtureHome } from './fixtures.ts'

/** Who called `sessions.index`, as the observer saw it. */
interface Run {
  readonly participant: string
  readonly correlationId: string
}

/**
 * Records every `sessions.index` call with its caller: the start in `seen`, the end in `done`. The scheduled run goes
 * through the kernel like any other call, so this sees it only if the plugin really invokes the operation instead of
 * indexing in its own fiber. `done` is what a test waits on before it looks at the index: a started run may still be
 * writing.
 */
const indexObserver = (seen: Queue.Queue<Run>, done: Queue.Queue<Run>): Plugin =>
  definePlugin({
    id: 'sessions-test-index-observer',
    version: '0.0.0',
    setup: Effect.sync(() => [
      contribute(sessionsIndex).observe({
        name: 'count-index-runs',
        tap: event =>
          event._tag !== 'Started' && event._tag !== 'Succeeded'
            ? Effect.void
            : Effect.flatMap(Effect.service(CurrentInvocation), invocation => {
                const run = { participant: invocation.participant.id, correlationId: invocation.correlationId }
                return event._tag === 'Started' ? Queue.offer(seen, run) : Queue.offer(done, run)
              }),
      }),
    ]),
  })

const alice = human('alice')

/** A fake user home, a fresh SQLite file and a kernel with threads, the archive and the observer, under `TestClock`. */
const scheduled = <A, E>(
  settings: Omit<SessionsSettings, 'home'>,
  seen: Queue.Queue<Run>,
  done: Queue.Queue<Run>,
  use: (input: { readonly kernel: KernelShape; readonly home: string }) => Effect.Effect<A, E, FileSystem.FileSystem | Path.Path>,
) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const root = yield* fs.makeTempDirectoryScoped({ prefix: 'sessions-scheduled-' })
    const home = path.join(root, 'home')
    yield* writeFixtureHome(home)
    return yield* Effect.gen(function* () {
      const kernel = yield* makeKernelWithBus([threadsPlugin, sessionsPlugin({ ...settings, home }), indexObserver(seen, done)])
      return yield* use({ kernel, home }).pipe(withInvocation(alice))
    }).pipe(Effect.provide(SqlitePlatform.node({ filename: path.join(root, 'notre.db') })))
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer))

/** Waits for one complete run: its `Started`, then the `Succeeded` that says the index is written. */
const oneRun = (seen: Queue.Queue<Run>, done: Queue.Queue<Run>) =>
  Effect.gen(function* () {
    const started = yield* Queue.take(seen)
    assert.deepStrictEqual(started, { participant: 'automation:sessions-index', correlationId: 'sessions-index' })
    yield* Queue.take(done)
  })

describe('the scheduled index', () => {
  it.effect(
    'reindexes the enabled sources every indexMinutes, through the kernel, as the sessions-index automation',
    () =>
      Effect.flatMap(
        Effect.gen(function* () {
          const seen = yield* Queue.unbounded<Run>()
          const done = yield* Queue.unbounded<Run>()

          return { seen, done }
        }),
        ({ seen, done }) =>
          scheduled({ indexMinutes: 10, sources: { claude: { enabled: true } } }, seen, done, ({ kernel, home }) =>
            Effect.gen(function* () {
              // The fork's first run happens as soon as the kernel is ready.
              yield* oneRun(seen, done)

              yield* TestClock.adjust('9 minutes')
              yield* Effect.yieldNow
              assert.strictEqual(yield* Queue.size(seen), 0, 'nothing indexes before the interval elapses')

              yield* TestClock.adjust('1 minute')
              yield* Effect.yieldNow
              assert.strictEqual(yield* Queue.size(seen), 1, 'ten minutes on, the schedule indexes once more')
              yield* oneRun(seen, done)
              assert.strictEqual(yield* Queue.size(seen), 0, 'one run per interval, not a burst')

              // A source enabled in config stays enabled: `sessions.sources` still offers its sessions and its time.
              const before = yield* kernel.invoke(sessionsSources, {})
              const claude = before.sources.find(source => source.source === 'claude')
              assert.deepInclude(claude, { enabled: true, sessions: 1 })
              assert.notStrictEqual(claude?.lastIndexedAt, null)

              // A session written after the last run is searchable after the next one, with no manual `sessions.index`.
              const fs = yield* FileSystem.FileSystem
              const path = yield* Path.Path
              yield* writeClaudeSession({
                fs,
                path,
                projectDir: path.join(home, '.claude', 'projects', '-work-extra'),
                id: 'claude-scheduled',
                said: 'scallop titanium umbrella',
                mtime: Date.parse('2026-12-01T09:00:00.000Z'),
              })
              yield* TestClock.adjust('10 minutes')
              yield* oneRun(seen, done)

              const found = yield* kernel.invoke(sessionsSearch, { query: 'scallop titanium umbrella' })
              assert.deepStrictEqual(
                found.hits.map(hit => hit.session.id),
                ['claude:claude-scheduled'],
                'the scheduled run picked up the new Claude Code session',
              )
            }),
          ),
      ),
    // Boots a kernel on a scratch SQLite home and indexes it three times.
    20_000,
  )

  it.effect(
    'records no run at all when indexMinutes is not set: the archive indexes only when asked',
    () =>
      Effect.flatMap(
        Effect.gen(function* () {
          const seen = yield* Queue.unbounded<Run>()
          const done = yield* Queue.unbounded<Run>()

          return { seen, done }
        }),
        ({ seen, done }) =>
          scheduled({}, seen, done, () =>
            Effect.gen(function* () {
              yield* TestClock.adjust('1 hour')
              yield* Effect.yieldNow
              assert.strictEqual(yield* Queue.size(seen), 0, 'off by default: no scheduled run ever')
            }),
          ),
      ),
    10_000,
  )
})
