import * as NodeServices from '@effect/platform-node/NodeServices'
import { assert, describe, it } from '@effect/vitest'
import { contribute, Verdict } from '@notrecode/kernel/contribution'
import { Kernel } from '@notrecode/kernel/kernel-service'
import { definePlugin } from '@notrecode/kernel/plugin'
import { runsStart } from '@notrecode/runs'
import { drainGateContribution } from '@notrecode/runtime-contracts/serve-restart'
import { threadsCreate } from '@notrecode/threads/contracts'
import { Deferred, Effect, Schedule, type Scope } from 'effect'
import { SqlClient } from 'effect/sql'
import { agentQueueAdd, agentQueueList, agentQueuePause } from '../src/queue-contracts.ts'
import { scratch, session } from './harness.ts'

/**
 * A server on older code shares the home and claims a queued row without writing `sending_until`, so the row keeps the
 * time of an earlier claim. A row in line therefore has none, or this server takes the row from the older one while it
 * sends.
 */

const agents = [{ id: 'default', model: 'scripted/default' }]
const [gatePlugin = '', gateName = ''] = drainGateContribution.split('/')

const rowOf = (threadId: string) =>
  Effect.flatMap(Effect.service(Kernel), kernel => Effect.map(kernel.invoke(agentQueueList, { threadId }), found => found.messages[0]))

const often = Schedule.spaced('20 millis')

const live = <A, E>(name: string, test: () => Effect.Effect<A, E, NodeServices.NodeServices | Scope.Scope>) =>
  it.live(name, () => Effect.scoped(Effect.provide(test(), NodeServices.layer)), 10_000)

/** The home's database, to write what a server that died left: no test can make a process die between two statements. */
const database = Effect.gen(function* () {
  const sql = yield* Deferred.make<SqlClient.SqlClient>()
  const plugin = definePlugin({
    id: 'fixture-database',
    version: '1.0.0',
    setup: Effect.gen(function* () {
      yield* Deferred.succeed(sql, yield* SqlClient.SqlClient)

      return []
    }),
  })

  return { plugin, sql: Deferred.await(sql) }
})

/** The claim of an older server, word for word. */
const olderClaims = (sql: SqlClient.SqlClient, id: string) =>
  sql`UPDATE message_queue SET state = 'sending', error = NULL, held_by = NULL, retry_at = NULL WHERE id = ${id}`

/** A paused thread, so a row in line there stays until the older server takes it. */
const pausedThread = Effect.gen(function* () {
  const kernel = yield* Kernel
  const thread = yield* kernel.invoke(threadsCreate, { title: 'older' })
  yield* kernel.invoke(agentQueuePause, { threadId: thread.id })

  return thread.id
})

/** Returns once this server has looked for lapsed claims: it put one back in line, on a paused thread of its own. */
const lookedForLapsed = (sql: SqlClient.SqlClient) =>
  Effect.gen(function* () {
    const threadId = yield* pausedThread
    yield* sql`INSERT INTO message_queue (id, thread_id, text, created_at, seq, state, sending_until) VALUES (${threadId}, ${threadId}, 'mail', 1, 900, 'sending', 1)`
    yield* rowOf(threadId).pipe(Effect.repeat({ schedule: often, until: row => row?.state === 'queued' }), Effect.timeout('8 seconds'))
  })

const agentLoop = { agents, queue: { retryMillis: [60, 600_000] } }

describe('a row an older server sends', () => {
  live('a row this server put back in line first is left to the older server', () =>
    Effect.gen(function* () {
      const dirs = yield* scratch
      const db = yield* database
      yield* session(
        { ...dirs, agentLoop, plugins: [db.plugin], turns: [] },
        Effect.gen(function* () {
          const sql = yield* db.sql
          const threadId = yield* pausedThread
          yield* sql`INSERT INTO message_queue (id, thread_id, text, created_at, seq, state, sending_until) VALUES ('older', ${threadId}, 'mail', 1, 1, 'sending', 1)`
          yield* rowOf(threadId).pipe(Effect.repeat({ schedule: often, until: row => row?.state === 'queued' }), Effect.timeout('8 seconds'))
          yield* olderClaims(sql, 'older')
          yield* lookedForLapsed(sql)
          assert.strictEqual((yield* rowOf(threadId))?.state, 'sending')
        }),
      )
    }),
  )

  live('a row that waited in line with an old time when this server started is left to the older server', () =>
    Effect.gen(function* () {
      const dirs = yield* scratch
      const before = yield* database
      const threadId = yield* session(
        { ...dirs, agentLoop, plugins: [before.plugin], turns: [] },
        Effect.gen(function* () {
          const id = yield* pausedThread
          const sql = yield* before.sql
          yield* sql`INSERT INTO message_queue (id, thread_id, text, created_at, seq, state, sending_until) VALUES ('older', ${id}, 'mail', 1, 1, 'queued', 1)`

          return id
        }),
      )
      const db = yield* database
      yield* session(
        { ...dirs, agentLoop, plugins: [db.plugin], turns: [] },
        Effect.gen(function* () {
          const sql = yield* db.sql
          yield* lookedForLapsed(sql)
          yield* olderClaims(sql, 'older')
          yield* lookedForLapsed(sql)
          assert.strictEqual((yield* rowOf(threadId))?.state, 'sending')
        }),
      )
    }),
  )

  live('a row that waits for its next try has no time of a claim', () =>
    Effect.gen(function* () {
      const dirs = yield* scratch
      const db = yield* database
      const refuses = definePlugin({
        id: gatePlugin,
        version: '1.0.0',
        setup: Effect.succeed([contribute(runsStart).admit({ name: gateName, guard: () => Effect.succeed(Verdict.deny('this server handed its port over')) })]),
      })
      yield* session(
        { ...dirs, agentLoop: { agents, queue: { retryMillis: [600_000] } }, plugins: [refuses, db.plugin], turns: [] },
        Effect.gen(function* () {
          const kernel = yield* Kernel
          const sql = yield* db.sql
          const thread = yield* kernel.invoke(threadsCreate, { title: 'refused' })
          yield* kernel.invoke(agentQueueAdd, { threadId: thread.id, text: 'mail' })
          yield* rowOf(thread.id).pipe(Effect.repeat({ schedule: often, until: row => row !== undefined && row.retryAt !== null }), Effect.timeout('8 seconds'))
          assert.deepStrictEqual(yield* sql`SELECT state, sending_until FROM message_queue`, [{ state: 'queued', sending_until: null }])
        }),
      )
    }),
  )
})
