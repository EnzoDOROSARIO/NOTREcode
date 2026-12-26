import { assert, describe, it } from '@effect/vitest'
import * as NodeServices from '@effect/platform-node/NodeServices'
import { migrate } from '@notrecode/storage'
import { SqlitePlatform } from '@notrecode/storage/platform-sqlite'
import { Effect } from 'effect'
import { SqlClient } from 'effect/sql'
import { makeGuestLinkStore } from '../src/guest-links.ts'
import { migrationLedger, migrations } from '../src/store.ts'

/** The thread an invitation's guests belong to outlives its used link, for links made before the record existed too. */

const before = migrations.slice(
  0,
  migrations.findIndex(migration => migration.id === '011-web-guest-links'),
)

const login = (sql: SqlClient.SqlClient, prefix: string, thread: string | null) =>
  sql`INSERT INTO web_logins (code_hash, participant, session_days, created_at, expires_at, participant_prefix, thread)
    VALUES (${`hash-${prefix}`}, '{"id":"x","kind":"human"}', 1, 1, 2, ${prefix}, ${thread})`

const session = (sql: SqlClient.SqlClient, participant: string) =>
  sql`INSERT INTO web_sessions (id, token_hash, participant, created_at, expires_at)
    VALUES (${participant}, ${participant}, ${JSON.stringify({ id: participant, kind: 'human' })}, 1, 2)`

const database = SqlitePlatform.node({ filename: ':memory:' })

describe('the thread of an invitation', () => {
  it.effect('is filed for the links an installation already has, from its logins and its invitations', () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient
      yield* migrate({ plugin: migrationLedger, migrations: before })
      yield* sql`CREATE TABLE invites (id TEXT PRIMARY KEY, thread TEXT NOT NULL)`
      yield* sql`INSERT INTO invites (id, thread) VALUES ('inv_used', 'th_used')`
      yield* login(sql, 'guest:inv_live', 'th_live')
      yield* login(sql, 'guest:inv_old', null)
      yield* session(sql, 'guest:inv_used:1')
      yield* session(sql, 'guest:inv_lost:1')

      yield* migrate({ plugin: migrationLedger, migrations })
      const links = yield* makeGuestLinkStore(sql).read(['guest:inv_used', 'guest:inv_live', 'guest:inv_old', 'guest:inv_lost', 'guest:inv_los'])
      assert.deepStrictEqual(links, [
        { prefix: 'guest:inv_used', thread: 'th_used', known: true },
        { prefix: 'guest:inv_live', thread: 'th_live', known: true },
        { prefix: 'guest:inv_old', thread: null, known: true },
        { prefix: 'guest:inv_lost', thread: null, known: true },
        { prefix: 'guest:inv_los', thread: null, known: false },
      ])
    }).pipe(Effect.provide([database, NodeServices.layer])),
  )

  it.effect('is the first one it was filed under, without an invites plugin as well', () =>
    Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient
      yield* migrate({ plugin: migrationLedger, migrations })
      const links = makeGuestLinkStore(sql)
      assert.strictEqual(yield* links.record({ prefix: 'guest:inv_a', thread: 'th_first' }), 'th_first')
      assert.strictEqual(yield* links.record({ prefix: 'guest:inv_a', thread: 'th_second' }), 'th_first')
    }).pipe(Effect.provide([database, NodeServices.layer])),
  )
})
