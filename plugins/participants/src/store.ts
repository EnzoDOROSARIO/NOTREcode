import { type Migration, migrate, transaction } from '@notrecode/storage'
import { Effect, Schema } from 'effect'
import { SqlClient } from 'effect/sql'
import { AvatarColor, AvatarMediaType, ParticipantsStorageFailure } from './contracts.ts'

/**
 * Profile rows over SQLite, created by the first profile call (not at boot: an installation that never shows a name
 * keeps no table). Avatar bytes live in the same database, content-addressed by `sha256:<hex>`; a row no profile points
 * at is deleted in the same transaction as the write that dropped the last pointer, so the table cannot grow with
 * orphans. Every SQL or decode failure is `ParticipantsStorageFailure` with the same recovery hint.
 */

const migrations: ReadonlyArray<Migration> = [
  {
    id: '001-participant-profiles',
    run: Effect.flatMap(Effect.service(SqlClient.SqlClient), sql =>
      Effect.gen(function* () {
        yield* sql`CREATE TABLE participant_profiles (
          participant TEXT NOT NULL,
          installation TEXT NOT NULL DEFAULT '',
          name TEXT,
          color TEXT,
          avatar_hash TEXT,
          updated_at INTEGER NOT NULL,
          PRIMARY KEY (participant, installation)
        )`
        yield* sql`CREATE TABLE participant_nicknames (
          viewer TEXT NOT NULL,
          participant TEXT NOT NULL,
          installation TEXT NOT NULL DEFAULT '',
          name TEXT NOT NULL,
          PRIMARY KEY (viewer, participant, installation)
        )`
        yield* sql`CREATE TABLE participant_avatars (
          hash TEXT PRIMARY KEY,
          media_type TEXT NOT NULL,
          bytes BLOB NOT NULL
        )`
        yield* sql`CREATE TABLE participant_devices (did TEXT PRIMARY KEY, name TEXT NOT NULL)`
      }),
    ),
  },
  {
    id: '002-guest-numbers',
    run: Effect.flatMap(Effect.service(SqlClient.SqlClient), sql =>
      Effect.asVoid(sql`CREATE TABLE participant_guests (participant TEXT PRIMARY KEY, number INTEGER NOT NULL UNIQUE)`),
    ),
  },
]

const storageFailure = (cause: { readonly message: string }) =>
  new ParticipantsStorageFailure({
    message: `participant profiles could not be read or written: ${cause.message}`,
    hint: 'Check that the SQLite file at dataDir/notrecode.sqlite is writable and not locked by another process, then retry.',
  })

const ProfileRow = Schema.Struct({
  participant: Schema.String,
  installation: Schema.String,
  name: Schema.NullOr(Schema.String),
  color: Schema.NullOr(AvatarColor),
  avatar_hash: Schema.NullOr(Schema.String),
  media_type: Schema.NullOr(AvatarMediaType),
  updated_at: Schema.Int,
})
export type ProfileRow = typeof ProfileRow.Type
const decodeProfiles = Schema.decodeUnknownEffect(Schema.Array(ProfileRow))
const CurrentRow = Schema.Struct({ name: Schema.NullOr(Schema.String), color: Schema.NullOr(AvatarColor), avatar_hash: Schema.NullOr(Schema.String) })
const decodeCurrent = Schema.decodeUnknownEffect(Schema.Array(CurrentRow))
const NicknameRow = Schema.Struct({ participant: Schema.String, name: Schema.String })
const decodeNicknames = Schema.decodeUnknownEffect(Schema.Array(NicknameRow))
const AvatarRow = Schema.Struct({ media_type: AvatarMediaType, bytes: Schema.Uint8Array })
const decodeAvatars = Schema.decodeUnknownEffect(Schema.Array(AvatarRow))
const DeviceRow = Schema.Struct({ name: Schema.String })
const decodeDevices = Schema.decodeUnknownEffect(Schema.Array(DeviceRow))
const GuestRow = Schema.Struct({ participant: Schema.String, number: Schema.Int })
const decodeGuests = Schema.decodeUnknownEffect(Schema.Array(GuestRow))

const profileColumns = `p.participant, p.installation, p.name, p.color, p.avatar_hash, a.media_type, p.updated_at`

/** An omitted field keeps the stored value; `null` clears it. */
const kept = <A>(next: A | null | undefined, previous: A | null | undefined): A | null => (next === undefined ? (previous ?? null) : next)

export interface ProfileWrite {
  readonly participant: string
  readonly installation: string
  readonly name?: string | null | undefined
  readonly color?: AvatarColor | null | undefined
  readonly avatarHash?: string | null | undefined
  readonly at: number
}

export const makeParticipantsStore = Effect.fn('participants store open')(function* (sql: SqlClient.SqlClient) {
  // Created by the first profile call, not at boot: an installation where nobody reads a name has no table.
  const ready = yield* Effect.cached(
    migrate({ plugin: 'participants', migrations }).pipe(Effect.provideService(SqlClient.SqlClient, sql), Effect.mapError(storageFailure)),
  )
  const run = <A, E extends { readonly message: string }>(effect: Effect.Effect<A, E>) =>
    Effect.flatMap(ready, () => effect.pipe(Effect.mapError(storageFailure)))

  /** Deletes every avatar no profile row points at; runs inside the write that may have dropped the last pointer. */
  const collectAvatars = sql`DELETE FROM participant_avatars WHERE hash NOT IN (SELECT avatar_hash FROM participant_profiles WHERE avatar_hash IS NOT NULL)`

  const rows = (options: { readonly ids: ReadonlyArray<string> }) =>
    options.ids.length === 0
      ? Effect.succeed<ReadonlyArray<ProfileRow>>([])
      : run(
          Effect.flatMap(
            sql`SELECT ${sql.literal(profileColumns)} FROM participant_profiles p LEFT JOIN participant_avatars a ON a.hash = p.avatar_hash WHERE ${sql.in('p.participant', options.ids)}`,
            decodeProfiles,
          ),
        )

  const rowsAll = () =>
    run(
      Effect.flatMap(
        sql`SELECT ${sql.literal(profileColumns)} FROM participant_profiles p LEFT JOIN participant_avatars a ON a.hash = p.avatar_hash ORDER BY p.updated_at DESC`,
        decodeProfiles,
      ),
    )

  const nicknames = (options: { readonly viewer: string; readonly ids: ReadonlyArray<string> }) =>
    options.ids.length === 0
      ? Effect.succeed<ReadonlyArray<{ readonly participant: string; readonly name: string }>>([])
      : run(
          Effect.flatMap(
            sql`SELECT participant, name FROM participant_nicknames WHERE viewer = ${options.viewer} AND ${sql.in('participant', options.ids)}`,
            decodeNicknames,
          ),
        )

  const deviceName = (did: string) =>
    run(Effect.map(Effect.flatMap(sql`SELECT name FROM participant_devices WHERE did = ${did}`, decodeDevices), rows => rows[0]?.name))

  const setDeviceName = (options: { readonly did: string; readonly name: string }) =>
    run(sql`INSERT INTO participant_devices (did, name) VALUES (${options.did}, ${options.name}) ON CONFLICT (did) DO UPDATE SET name = excluded.name`)

  /**
   * Gives a guest the next number the first time it joins; a guest that signs in again keeps its number. SQLite parses
   * an upsert after `INSERT … SELECT` only when the SELECT has a WHERE clause, hence `WHERE true`.
   */
  const numberGuest = (participant: string) =>
    run(
      sql`INSERT INTO participant_guests (participant, number)
        SELECT ${participant}, COALESCE(MAX(number), 0) + 1 FROM participant_guests WHERE true
        ON CONFLICT (participant) DO NOTHING`,
    )

  const guestNumbers = (ids: ReadonlyArray<string>) =>
    ids.length === 0
      ? Effect.succeed(new Map<string, number>())
      : run(
          Effect.map(
            Effect.flatMap(sql`SELECT participant, number FROM participant_guests WHERE ${sql.in('participant', ids)}`, decodeGuests),
            rows => new Map(rows.map(row => [row.participant, row.number] as const)),
          ),
        )

  const write = (options: ProfileWrite) =>
    run(
      transaction(
        Effect.gen(function* () {
          const current = yield* Effect.flatMap(
            sql`SELECT name, color, avatar_hash FROM participant_profiles WHERE participant = ${options.participant} AND installation = ${options.installation}`,
            decodeCurrent,
          )
          const previous = current[0]
          const name = kept(options.name, previous?.name)
          const color = kept(options.color, previous?.color)
          const avatarHash = kept(options.avatarHash, previous?.avatar_hash)
          if (name === null && color === null && avatarHash === null) {
            yield* sql`DELETE FROM participant_profiles WHERE participant = ${options.participant} AND installation = ${options.installation}`
          } else {
            yield* sql`INSERT INTO participant_profiles (participant, installation, name, color, avatar_hash, updated_at)
              VALUES (${options.participant}, ${options.installation}, ${name}, ${color}, ${avatarHash}, ${options.at})
              ON CONFLICT (participant, installation) DO UPDATE SET
                name = excluded.name, color = excluded.color, avatar_hash = excluded.avatar_hash, updated_at = excluded.updated_at`
          }
          yield* collectAvatars
        }),
      ).pipe(Effect.provideService(SqlClient.SqlClient, sql)),
    )

  const nickname = (options: { readonly viewer: string; readonly participant: string; readonly installation: string; readonly name: string | null }) =>
    run(
      options.name === null
        ? sql`DELETE FROM participant_nicknames WHERE viewer = ${options.viewer} AND participant = ${options.participant} AND installation = ${options.installation}`
        : sql`INSERT INTO participant_nicknames (viewer, participant, installation, name)
            VALUES (${options.viewer}, ${options.participant}, ${options.installation}, ${options.name})
            ON CONFLICT (viewer, participant, installation) DO UPDATE SET name = excluded.name`,
    )

  const putAvatar = (options: { readonly hash: string; readonly mediaType: AvatarMediaType; readonly bytes: Uint8Array }) =>
    run(
      sql`INSERT INTO participant_avatars (hash, media_type, bytes) VALUES (${options.hash}, ${options.mediaType}, ${options.bytes}) ON CONFLICT (hash) DO NOTHING`,
    )

  /** The avatar bytes, only while some profile still references the hash: never a blob oracle for an unused hash. */
  const avatar = (hash: string) =>
    run(
      Effect.map(
        Effect.flatMap(
          sql`SELECT a.media_type, a.bytes FROM participant_avatars a WHERE a.hash = ${hash} AND EXISTS (SELECT 1 FROM participant_profiles p WHERE p.avatar_hash = a.hash)`,
          decodeAvatars,
        ),
        rows => rows[0],
      ),
    )

  /** Keeps the newest `limit` peer profiles; an announcement past it evicts the oldest, and its avatar with it. */
  const evictPeers = (limit: number) =>
    run(
      transaction(
        Effect.gen(function* () {
          yield* sql`DELETE FROM participant_profiles WHERE installation <> '' AND rowid IN (
            SELECT rowid FROM participant_profiles WHERE installation <> '' ORDER BY updated_at DESC, rowid DESC LIMIT -1 OFFSET ${limit}
          )`
          yield* collectAvatars
        }),
      ).pipe(Effect.provideService(SqlClient.SqlClient, sql)),
    )

  return { rows, rowsAll, nicknames, deviceName, setDeviceName, numberGuest, guestNumbers, write, nickname, putAvatar, avatar, evictPeers }
})

export type ParticipantsStore = Effect.Success<ReturnType<typeof makeParticipantsStore>>
