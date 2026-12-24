import { assert, describe, it } from '@effect/vitest'
import { migrate } from '@notrecode/storage'
import { SqlitePlatform } from '@notrecode/storage/platform-sqlite'
import { Duration, Effect, Stream } from 'effect'
import { SqlClient } from 'effect/sql'
import { TestClock } from 'effect/testing'
import { makeRegistry, migrations } from '../src/supervisor/registry.ts'
import { tableReads } from '../src/table-mark.ts'

/** Follows the reads of a table whose mark a test moves, one look every 2 s. */
const following = (first: string | undefined) =>
  Effect.gen(function* () {
    const state = { mark: first, reads: 0 }
    const reads = tableReads({ mark: Effect.sync(() => state.mark), every: Duration.seconds(2) })
    yield* Effect.forkScoped(Stream.runForEach(reads, () => Effect.sync(() => (state.reads += 1))))
    yield* TestClock.adjust('1 millis')

    return state
  })

describe('reading the process table', () => {
  it.effect('reads it once while the supervisor changes nothing, and again as soon as it did', () =>
    Effect.gen(function* () {
      const state = yield* following('one')
      assert.strictEqual(state.reads, 1)
      yield* TestClock.adjust('20 seconds')
      assert.strictEqual(state.reads, 1, 'ten looks at the same mark read nothing')
      state.mark = 'two'
      yield* TestClock.adjust('2 seconds')
      assert.strictEqual(state.reads, 2)
    }),
  )

  it.effect('reads it every 30 s all the same, for a supervisor that was killed', () =>
    Effect.gen(function* () {
      const state = yield* following('one')
      yield* TestClock.adjust('60 seconds')
      assert.strictEqual(state.reads, 3)
    }),
  )

  it.effect('reads it at every look while the supervisor leaves no mark', () =>
    Effect.gen(function* () {
      const state = yield* following(undefined)
      yield* TestClock.adjust('10 seconds')
      assert.strictEqual(state.reads, 6)
    }),
  )

  it.effect('every write to the table moves the mark, after the row is there; a read does not', () =>
    Effect.gen(function* () {
      yield* migrate({ plugin: 'processes-supervisor', migrations })
      const sql = yield* SqlClient.SqlClient
      const seen: Array<unknown> = []
      const registry = makeRegistry(
        sql,
        sql`SELECT status, pid, restarts FROM processes`.pipe(
          Effect.orDie,
          Effect.map(rows => void seen.push(rows[0])),
        ),
      )
      const spec = {
        name: 'web',
        command: 'pnpm dev',
        cwd: '/work',
        thread: null,
        env: {},
        ports: {},
        restart: { policy: 'never', maxRestarts: 3 },
        terminal: false,
      } as const
      yield* registry.insert('id-1', spec, '/log', 1)
      yield* registry.markRunning('web', 41, 2)
      yield* registry.markRestarting('web', 1, 3)
      yield* registry.markFinished('web', 'failed', 1, 'Exited with code 1.', 4)
      yield* registry.reuse(spec, '/log', 5)
      yield* registry.markStopped('web', 'Stopped by request.', 6)
      yield* registry.list()
      yield* registry.find('web')
      yield* registry.countRunning()
      assert.deepStrictEqual(seen, [
        { status: 'running', pid: null, restarts: 0 },
        { status: 'running', pid: 41, restarts: 0 },
        { status: 'running', pid: null, restarts: 1 },
        { status: 'failed', pid: null, restarts: 1 },
        { status: 'running', pid: null, restarts: 0 },
        { status: 'stopped', pid: null, restarts: 0 },
      ])
    }).pipe(Effect.provide(SqlitePlatform.node({ filename: ':memory:' }))),
  )
})
