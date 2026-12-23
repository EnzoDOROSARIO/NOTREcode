import * as NodeServices from '@effect/platform-node/NodeServices'
import { SqlitePlatform } from '@notrecode/storage/platform-sqlite'
import { assert, describe, it } from '@effect/vitest'
import { activityPlugin } from '@notrecode/activity'
import { activityList } from '@notrecode/activity/contracts'
import { CallerGrant } from '@notrecode/kernel/invocation'
import { makeKernel } from '@notrecode/kernel/kernel'
import { makeServerClientsPlugin, serverHistory } from '@notrecode/server-clients'
import { Effect, Layer } from 'effect'
import { SqlClient } from 'effect/sql'

/**
 * The `session` activity kind over `server.history`: one row per past client session. That read is @admin, so the kind
 * is declared as needing `server.history` in `activityKindReads` and a restricted caller gets it withheld, never
 * scanned — the denial case repeats the fan-out's grant check through the real adapter.
 */

/** A session row as the store writes it: the test seeds the table the plugin migrates on its first history read. */
const seedSession = (sql: SqlClient.SqlClient, fields: { readonly id: string; readonly openedAt: number }) =>
  sql`INSERT INTO server_client_sessions
    (id, transport, participant, participant_kind, installation, via, client_kind, client_name, client_version, host, os_user,
      remote_address, remote, opened_at, last_seen_at, closed_at, calls)
    VALUES (${fields.id}, 'websocket', 'alice', 'human', NULL, 'token', 'cli', 'notre', '0.1.0', NULL, NULL,
      '192.168.1.20', 1, ${fields.openedAt}, ${fields.openedAt}, NULL, 3)`

const seeded = Effect.gen(function* () {
  const kernel = yield* makeKernel([makeServerClientsPlugin({ panel: false }), activityPlugin({ kinds: ['session'] })])
  // A history read opens the table (migrate is cached on the first read); the seed stands in for the transport's writer.
  yield* kernel.invoke(serverHistory, {})
  const sql = yield* SqlClient.SqlClient
  yield* seedSession(sql, { id: 's-old', openedAt: 1_000 })
  yield* seedSession(sql, { id: 's-new', openedAt: 2_000 })

  return kernel
})

describe('server-clients activity kind', () => {
  it.effect('lists one entry per past session: who connected, how, and the command that digs in', () =>
    Effect.gen(function* () {
      const kernel = yield* seeded
      const listed = yield* kernel.invoke(activityList, {})

      assert.deepStrictEqual(listed.kinds, [{ kind: 'session', state: 'ok', count: 2, message: null }])
      assert.deepStrictEqual(
        listed.entries.map(entry => [entry.id, entry.at, entry.level, entry.title, entry.detail, entry.inspect]),
        [
          ['session:s-new', 2_000, 'info', 'alice connected via websocket', 'via token · notre · 192.168.1.20 · 3 calls', 'notre server history'],
          ['session:s-old', 1_000, 'info', 'alice connected via websocket', 'via token · notre · 192.168.1.20 · 3 calls', 'notre server history'],
        ],
      )
    }).pipe(Effect.scoped, Effect.provide(Layer.mergeAll(SqlitePlatform.node({ filename: ':memory:' }), NodeServices.layer))),
  )

  it.effect('withholds sessions from a caller whose grant lacks server.history, and never scans the kind', () =>
    Effect.gen(function* () {
      const kernel = yield* seeded
      const refused = yield* kernel.invoke(activityList, {}).pipe(Effect.provideService(CallerGrant, new Set(['activity.list'])))

      assert.deepStrictEqual(refused.entries, [])
      const [session] = refused.kinds
      assert.deepStrictEqual([session?.kind, session?.state, session?.count], ['session', 'withheld', 0])
      assert.match(session?.message ?? '', /server\.history/)
    }).pipe(Effect.scoped, Effect.provide(Layer.mergeAll(SqlitePlatform.node({ filename: ':memory:' }), NodeServices.layer))),
  )
})
