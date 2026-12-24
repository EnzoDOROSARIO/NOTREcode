/**
 * What one count of the thread list costs (`threads.counts`) on a history of thousands of runs, right after one run
 * changed, which is when the server counts again; and what reading each thread's newest runs (`runs.list`) is of it.
 */
import * as NodeServices from '@effect/platform-node/NodeServices'
import { Clock, Effect, Path } from 'effect'
import { SqlClient } from 'effect/sql'
import { Kernel } from '@notrecode/kernel/kernel-service'
import { scratch, session } from '../../../plugins/agent-loop/test/harness.ts'
import { runsList } from '../../../plugins/runs/src/contracts.ts'
import { RunLifecycle } from '../../../plugins/runs/src/run-machine.ts'
import { SqlitePlatform } from '../../../packages/storage/src/platform-sqlite.ts'
import { threadsCounts } from '../../../plugins/threads/src/facts-contracts.ts'

const turn = 'agent.turn'
const minute = 60_000

/** Threads of uneven length: half ran NOTREcode's own turns, half an outside CLI's, as a real installation mixes them. */
const seed = Effect.fn('bench counts seed')(function* (options: { readonly threads: number; readonly runs: number; readonly now: number }) {
  const sql = yield* SqlClient.SqlClient
  const snapshot = JSON.stringify({ ...JSON.parse(RunLifecycle.initial('bench').persisted), status: 'done', value: 'completed' })
  const input = JSON.stringify({ agent: 'default', model: 'scripted/default', account: 'one', prompt: 'x'.repeat(2_000) })
  const threads = Array.from({ length: options.threads }, (_, index) => ({ id: `bench-thread-${index}`, at: options.now - index * minute }))
  const runs = Array.from({ length: options.runs }, (_, index) => {
    const thread = index < options.threads ? index : Math.floor(options.threads * ((index % 997) / 997) ** 3)
    return {
      id: `bench-run-${index}`,
      thread: `bench-thread-${thread}`,
      kind: thread % 2 === 0 ? turn : 'agent.external.claude',
      at: options.now - (index + 5) * minute,
    }
  })
  yield* sql`INSERT INTO threads (id, title, created_by, created_at, updated_at)
      SELECT json_extract(value, '$.id'), 'bench', '{"id":"bench","kind":"human"}', json_extract(value, '$.at'), json_extract(value, '$.at') FROM json_each(${JSON.stringify(threads)})`
  yield* sql`INSERT INTO messages (id, thread_id, seq, parts, author, correlation_id, at)
      SELECT 'message-' || json_extract(value, '$.id'), json_extract(value, '$.id'), 1, '[{"_tag":"Text","text":"hello"}]', '{"id":"bench","kind":"human"}', 'bench', json_extract(value, '$.at')
      FROM json_each(${JSON.stringify(threads)})`
  yield* sql`INSERT INTO runs (run_id, kind, thread_id, input, snapshot, state, pin_identity, pin_plugins, created_at, updated_at, last_activity_at)
      SELECT json_extract(value, '$.id'), json_extract(value, '$.kind'), json_extract(value, '$.thread'), ${input}, ${snapshot}, 'completed', 'bench', '[]',
        json_extract(value, '$.at'), json_extract(value, '$.at'), json_extract(value, '$.at') FROM json_each(${JSON.stringify(runs)})`

  return threads.map(thread => thread.id)
})

const middle = (samples: ReadonlyArray<number>) => {
  const sorted = samples.toSorted((left, right) => left - right)
  const at = (share: number) => Math.round((sorted[Math.floor(sorted.length * share)] ?? 0) * 10) / 10

  return { p50: at(0.5), p95: at(0.95) }
}

export const measure = (options: { readonly threads: number; readonly runs: number; readonly asks: number }) =>
  Effect.gen(function* () {
    const path = yield* Path.Path
    const dirs = yield* scratch

    return yield* session(
      { home: dirs.home, workspace: dirs.workspace, turns: [] },
      Effect.gen(function* () {
        const kernel = yield* Kernel
        // The first count boots what counting needs, the runs tables included.
        yield* kernel.invoke(threadsCounts, {})

        return yield* Effect.gen(function* () {
          const sql = yield* SqlClient.SqlClient
          const threadIds = yield* seed({ ...options, now: yield* Clock.currentTimeMillis })
          const timed = <A, E, R>(work: Effect.Effect<A, E, R>) =>
            Effect.gen(function* () {
              const samples: Array<number> = []
              for (let ask = -1; ask < options.asks; ask++) {
                yield* sql`UPDATE runs SET updated_at = ${yield* Clock.currentTimeMillis} WHERE run_id = ${`bench-run-${ask + 1}`}`
                const start = performance.now()
                yield* work
                // The first ask reads everything.
                if (ask >= 0) samples.push(performance.now() - start)
              }

              return middle(samples)
            })

          return {
            ...options,
            countMs: yield* timed(kernel.invoke(threadsCounts, {})),
            newestRunMs: yield* timed(kernel.invoke(runsList, { threadIds, perThread: 1, limit: 1000 })),
            newestTurnMs: yield* timed(kernel.invoke(runsList, { threadIds, kind: turn, perThread: 1, limit: 1000 })),
          }
        }).pipe(Effect.provide(SqlitePlatform.node({ filename: path.join(dirs.home, 'data', 'notrecode.sqlite') })))
      }),
    )
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer))
