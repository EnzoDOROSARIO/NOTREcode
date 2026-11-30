import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { cursorOf, followTimeline } from '@maocode/activity/cli/activity'
import type { ActivityEntry } from '@maocode/activity/contracts'
import { Effect, Fiber, FileSystem, Path, Ref, type Scope } from 'effect'
import { TestClock } from 'effect/testing'
import { runCliIn, scratch, startCli } from './harness.ts'

/**
 * `mao activity -f` (plans/activity-log.md, lead decision 1): the timeline polled with a cursor (`at|id`), so the rows a
 * reader already saw never print twice and a row that appears later prints once. The loop is driven by the test clock;
 * the last case proves the flag reaches the real CLI, which keeps running after its first page.
 */

const row = (at: number, over: Partial<ActivityEntry> = {}): ActivityEntry => ({
  id: `plugin:${at}`,
  kind: 'plugin',
  at,
  level: 'info',
  title: `row ${at}`,
  detail: null,
  thread: null,
  project: null,
  inspect: 'mao plugins history',
  ...over,
})

/** One page of the timeline, as `activity.list` answers it. */
const page = (entries: ReadonlyArray<ActivityEntry>) => ({ entries, kinds: [{ kind: 'plugin', state: 'ok' as const, count: entries.length, message: null }] })

describe('mao activity -f: the cursor', () => {
  it.effect('prints only the entries that appeared after the last one printed, once, on the test clock', () =>
    Effect.gen(function* () {
      const pages = yield* Ref.make([page([row(3), row(2)]), page([row(4), row(3), row(2)])])
      const emitted = yield* Ref.make<ReadonlyArray<ReadonlyArray<string>>>([])
      const call = Ref.modify(pages, (all: ReadonlyArray<ReturnType<typeof page>>) => {
        const [head, ...rest] = all
        return [head ?? page([]), rest] as const
      })
      const fiber = yield* Effect.forkScoped(
        followTimeline({
          call,
          emit: next => Ref.update(emitted, all => [...all, next.entries.map(entry => entry.title)]),
          intervalMs: 1000,
          initial: cursorOf([row(3), row(2)]),
        }),
      )
      // One tick prints nothing: the page repeats what the first page already showed.
      yield* TestClock.adjust(1000)
      yield* Effect.yieldNow
      assert.deepStrictEqual(yield* Ref.get(emitted), [], 'a page with no new entry prints nothing')
      // The next tick sees one entry that is newer: exactly that one prints.
      yield* TestClock.adjust(1000)
      yield* Effect.yieldNow
      assert.deepStrictEqual(yield* Ref.get(emitted), [['row 4']])
      yield* Fiber.interrupt(fiber)
    }),
  )

  it.effect('two entries at the same millisecond both print, in the page’s order', () =>
    Effect.gen(function* () {
      const pages = yield* Ref.make([page([row(5, { id: 'plugin:b' }), row(5, { id: 'plugin:a' })])])
      const emitted = yield* Ref.make<ReadonlyArray<string>>([])
      const call = Ref.modify(pages, (all: ReadonlyArray<ReturnType<typeof page>>) => {
        const [head, ...rest] = all
        return [head ?? page([]), rest] as const
      })
      const fiber = yield* Effect.forkScoped(
        followTimeline({
          call,
          emit: next => Ref.update(emitted, all => [...all, ...next.entries.map(entry => entry.id)]),
          intervalMs: 1000,
          initial: cursorOf([]),
        }),
      )
      yield* TestClock.adjust(1000)
      yield* Effect.yieldNow
      yield* TestClock.adjust(1000)
      yield* Effect.yieldNow
      // Both share one millisecond: the id breaks the cursor tie, and both print (newest first, as the page lists them).
      assert.deepStrictEqual(yield* Ref.get(emitted), ['plugin:b', 'plugin:a'])
      yield* Fiber.interrupt(fiber)
    }),
  )
})

const live = (name: string, test: () => Effect.Effect<void, unknown, NodeServices.NodeServices | Scope.Scope>, timeout?: number) =>
  it.live(name, () => test().pipe(Effect.scoped, Effect.provide(NodeServices.layer)), timeout)

/** A plugin file that loads without touching a capability: enough for the plugin host to record one generation. */
const plugin = `import { definePlugin } from '@maocode/kernel'
import { Effect } from 'effect'

export default definePlugin({ id: 'timekeeper', version: '1.0.0', setup: Effect.succeed([]) })
`

describe('mao activity -f: the CLI', () => {
  live(
    'prints its first page, then keeps following instead of exiting',
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem
        const path = yield* Path.Path
        const dirs = yield* scratch
        // Inside the package, so the plugin file's bare imports resolve from this package's node_modules.
        const home = path.join(import.meta.dirname, '..', '.runtime', `${Date.now()}-${Math.random().toString(36).slice(2)}`)
        yield* Effect.addFinalizer(() => Effect.ignore(fs.remove(home, { recursive: true })))
        yield* fs.makeDirectory(path.join(home, 'plugins'), { recursive: true })
        yield* fs.writeFileString(path.join(home, 'plugins', 'timekeeper.plugin.ts'), plugin)
        // `--help` writes the cached command manifest, so `activity` resolves before the follow run.
        const help = yield* runCliIn({ home, project: dirs.project, args: ['--help'] })
        assert.strictEqual(help.exitCode, 0, help.output)

        const follow = yield* startCli({ home, project: dirs.project, args: ['activity', '-f', '--interval', '50', '--since', '2h', '--kinds', 'plugin'] })
        const first = yield* follow.nextLine
        assert.include(first, 'timekeeper active', 'the first page is the timeline that already exists')
        // Still running: `stop` is what ends it, exactly like Ctrl-C on a tail.
        const stopped = yield* follow.stop
        assert.include(stopped.stderr, 'mao plugins history', 'the row keeps its dimmed `→` line')
      }),
    // Two CLI boots (the manifest, then the follow), each loading the runtime and its plugin host.
    90_000,
  )
})
