import type { Migration } from '@notrecode/storage'
import { Effect } from 'effect'
import { SqlClient } from 'effect/sql'
import { WebFailure } from './contracts.ts'

/**
 * The thread each invitation's guests belong to, one row per guest prefix. A login row names its thread too, but it is
 * dropped once used or expired while its guests stay signed in, so who may list or end them needs its own record.
 *
 * Earlier links are filed from the logins and joins still kept, and from the invitations themselves where the invites
 * plugin shares this database: a used link has left no other trace of its thread.
 */
export const guestLinksMigration: Migration = {
  // migration-guard-allow: one row per invitation or link; 20,000 made-up ones in each of the three tables take 17 ms in memory (2026-12-26), once
  id: '011-web-guest-links',
  run: Effect.flatMap(Effect.service(SqlClient.SqlClient), sql =>
    Effect.gen(function* () {
      yield* sql`CREATE TABLE web_guest_links (prefix TEXT PRIMARY KEY, thread TEXT NOT NULL)`
      const invites = yield* sql`SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'invites'`
      if (invites.length > 0) yield* sql`INSERT OR IGNORE INTO web_guest_links (prefix, thread) SELECT 'guest:' || id, thread FROM invites`
      yield* sql`INSERT OR IGNORE INTO web_guest_links (prefix, thread)
        SELECT participant_prefix, thread FROM web_logins WHERE participant_prefix IS NOT NULL AND thread IS NOT NULL ORDER BY created_at`
      yield* sql`INSERT OR IGNORE INTO web_guest_links (prefix, thread)
        SELECT prefix, thread FROM web_guest_joins WHERE thread IS NOT NULL ORDER BY created_at`
    }),
  ),
}

const storageFailure = (cause: { readonly message?: string; readonly _tag?: string }) =>
  new WebFailure({
    message: `the invitation links could not be read or written: ${cause.message ?? cause._tag ?? 'unknown error'}`,
    hint: 'Check that the SQLite database file is writable and not locked by another process, then retry.',
  })

/** One invitation as web-auth knows it: its thread, or none, and then whether anything of it is stored here at all. */
export interface GuestLink {
  readonly prefix: string
  readonly thread: string | null
  readonly known: boolean
}

export const makeGuestLinkStore = (sql: SqlClient.SqlClient) => {
  /** Files an invitation under its thread and answers the one it is filed under: the first thread stays. */
  const record = (input: { readonly prefix: string; readonly thread: string }) =>
    Effect.gen(function* () {
      yield* sql`INSERT OR IGNORE INTO web_guest_links (prefix, thread) VALUES (${input.prefix}, ${input.thread})`
      const rows = yield* sql<{ readonly thread: string }>`SELECT thread FROM web_guest_links WHERE prefix = ${input.prefix}`

      return rows[0]?.thread ?? input.thread
    }).pipe(Effect.mapError(storageFailure))

  /** Whether a login or a session exists for a prefix filed under no thread; the range is `guestSessions`'s own boundary. */
  const stored = (prefix: string) =>
    Effect.map(
      sql`SELECT 1 FROM web_logins WHERE participant_prefix = ${prefix}
        UNION ALL SELECT 1 FROM web_sessions
          WHERE json_extract(participant, '$.id') >= ${`${prefix}:`} AND json_extract(participant, '$.id') < ${`${prefix};`}
        LIMIT 1`,
      rows => rows.length > 0,
    )

  const read = (prefixes: ReadonlyArray<string>) =>
    Effect.gen(function* () {
      if (prefixes.length === 0) return []
      const rows = yield* sql<{ readonly prefix: string; readonly thread: string }>`SELECT prefix, thread FROM web_guest_links
        WHERE ${sql.in('prefix', prefixes)}`
      const threads = new Map(rows.map(row => [row.prefix, row.thread] as const))

      return yield* Effect.forEach(new Set(prefixes), prefix => {
        const thread = threads.get(prefix) ?? null
        return Effect.map(thread === null ? stored(prefix) : Effect.succeed(true), (known): GuestLink => ({ prefix, thread, known }))
      })
    }).pipe(Effect.mapError(storageFailure))

  return { record, read }
}
