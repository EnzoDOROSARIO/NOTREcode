import { type Migration, migrate } from '@maocode/storage'
import { Effect, Option, Schema } from 'effect'
import { SqlClient } from 'effect/sql'
import {
  type Drop,
  DropEventKind,
  type DropFailure,
  DropFailure as DropFailureClass,
  DropKind,
  DropStatus,
  type SealedEnvelope,
  TargetKind,
} from './contracts.ts'

/** How many audit rows one participant keeps: the newest, so the trail stays bounded on a long-lived installation. */
const dropEventKeep = 1000

/**
 * There is no timer and no table at boot: the first drop call creates `drops`, `drop_keys` and `drop_events`, and every
 * read, send or open sweeps the bounded set of expired rows it meets. The payload columns (`text`, `artifact`,
 * `envelope`) live in the same row, so a one-time open is one `DELETE … RETURNING`: there is no window where two readers
 * both get the secret.
 */
const migrations: ReadonlyArray<Migration> = [
  {
    id: '001-drop',
    run: Effect.flatMap(Effect.service(SqlClient.SqlClient), sql =>
      Effect.gen(function* () {
        yield* sql`CREATE TABLE drops (
          id TEXT PRIMARY KEY,
          recipient TEXT NOT NULL,
          sender TEXT NOT NULL,
          target_kind TEXT NOT NULL,
          kind TEXT NOT NULL,
          name TEXT,
          size INTEGER NOT NULL,
          risky INTEGER NOT NULL,
          media_type TEXT,
          thread TEXT,
          note TEXT,
          status TEXT NOT NULL,
          view_once INTEGER NOT NULL,
          text TEXT,
          artifact TEXT,
          envelope TEXT,
          created_at INTEGER NOT NULL,
          expires_at INTEGER NOT NULL
        )`
        yield* sql`CREATE INDEX drops_inbox ON drops (recipient, created_at DESC)`
        yield* sql`CREATE INDEX drops_outbox ON drops (sender, created_at DESC)`
        yield* sql`CREATE INDEX drops_expiry ON drops (expires_at)`
        yield* sql`CREATE TABLE drop_keys (
          participant TEXT PRIMARY KEY,
          key TEXT NOT NULL,
          registered_at INTEGER NOT NULL
        )`
        yield* sql`CREATE TABLE drop_events (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          drop_id TEXT NOT NULL,
          at INTEGER NOT NULL,
          event TEXT NOT NULL,
          actor TEXT NOT NULL,
          target_kind TEXT NOT NULL
        )`
        yield* sql`CREATE INDEX drop_events_drop ON drop_events (drop_id, at DESC)`
      }),
    ),
  },
]

/** What the store keeps about one drop: the payload columns are never part of the `Drop` view. */
export interface StoredDrop {
  readonly id: string
  readonly recipient: string
  readonly sender: string
  readonly targetKind: typeof TargetKind.Type
  readonly kind: typeof DropKind.Type
  readonly name: string | null
  readonly size: number
  readonly risky: boolean
  readonly mediaType: string | null
  readonly thread: string | null
  readonly note: string | null
  readonly status: typeof DropStatus.Type
  readonly viewOnce: boolean
  readonly text: string | null
  readonly artifact: string | null
  readonly envelope: SealedEnvelope | null
  readonly createdAt: number
  readonly expiresAt: number
}

const RawDrop = Schema.Struct({
  id: Schema.String,
  recipient: Schema.String,
  sender: Schema.String,
  target_kind: TargetKind,
  kind: Schema.String,
  name: Schema.NullOr(Schema.String),
  size: Schema.Number,
  risky: Schema.Number,
  media_type: Schema.NullOr(Schema.String),
  thread: Schema.NullOr(Schema.String),
  note: Schema.NullOr(Schema.String),
  status: Schema.String,
  view_once: Schema.Number,
  text: Schema.NullOr(Schema.String),
  artifact: Schema.NullOr(Schema.String),
  envelope: Schema.NullOr(Schema.String),
  created_at: Schema.Number,
  expires_at: Schema.Number,
})
type RawDrop = typeof RawDrop.Type

const RawEvent = Schema.Struct({
  id: Schema.Number,
  drop_id: Schema.String,
  at: Schema.Number,
  event: DropEventKind,
  actor: Schema.String,
  target_kind: TargetKind,
})
type RawEvent = typeof RawEvent.Type

const decodeRaw = Schema.decodeUnknownOption(Schema.Array(RawDrop))
const decodeRawEvents = Schema.decodeUnknownOption(Schema.Array(RawEvent))
const decodeEnvelope = Schema.decodeUnknownOption(
  Schema.fromJsonString(
    Schema.Struct({
      v: Schema.Literal(1),
      ephemeral: Schema.String,
      salt: Schema.String,
      nonce: Schema.String,
      ciphertext: Schema.String,
      header: Schema.String,
    }),
  ),
)
const decodeKeys = Schema.decodeUnknownOption(Schema.Array(Schema.Struct({ key: Schema.String })))
const decodeExpired = Schema.decodeUnknownOption(
  Schema.Array(Schema.Struct({ id: Schema.String, artifact: Schema.NullOr(Schema.String), recipient: Schema.String, target_kind: TargetKind })),
)

const MessageField = Schema.decodeUnknownOption(Schema.Struct({ message: Schema.String }))
const DropFailureTag = Schema.decodeUnknownOption(
  Schema.Struct({ _tag: Schema.Literal('DropFailure'), message: Schema.String, reason: Schema.String, hint: Schema.String }),
)

const messageOf = (error: unknown): string => {
  const decoded = MessageField(error)
  return Option.isSome(decoded) ? decoded.value.message : 'an error without a message'
}

const asDropFailure = (error: unknown): DropFailure | undefined => {
  const decoded = DropFailureTag(error)
  // SAFETY: the decoded fields are exactly DropFailure's declared struct, so the class instance is the same contract.
  return Option.isSome(decoded) ? (error as DropFailure) : undefined
}

const storage = (message: string) =>
  new DropFailureClass({
    reason: 'storage',
    message: `the drop store could not be read or written: ${message}`,
    hint: 'Check that the SQLite database file is writable and not locked by another process, then retry.',
  })

const decodeSome = <A>(option: Option.Option<A>, what: string): Effect.Effect<A, DropFailure> =>
  Option.isSome(option) ? Effect.succeed(option.value) : Effect.fail(storage(`a ${what} row did not decode`))

const asKind = (value: string) => (Schema.is(DropKind)(value) ? Effect.succeed(value) : Effect.fail(storage(`unknown drop kind ${value}`)))
const asStatus = (value: string) => (Schema.is(DropStatus)(value) ? Effect.succeed(value) : Effect.fail(storage(`unknown drop status ${value}`)))

const toStored = (raw: RawDrop): Effect.Effect<StoredDrop, DropFailure> =>
  Effect.gen(function* () {
    const envelope = raw.envelope === null ? null : yield* decodeSome(decodeEnvelope(raw.envelope), 'envelope')
    return {
      id: raw.id,
      recipient: raw.recipient,
      sender: raw.sender,
      targetKind: raw.target_kind,
      kind: yield* asKind(raw.kind),
      name: raw.name,
      size: raw.size,
      risky: raw.risky === 1,
      mediaType: raw.media_type,
      thread: raw.thread,
      note: raw.note,
      status: yield* asStatus(raw.status),
      viewOnce: raw.view_once === 1,
      text: raw.text,
      artifact: raw.artifact,
      envelope,
      createdAt: raw.created_at,
      expiresAt: raw.expires_at,
    }
  })

/** The public metadata view: no payload column crosses this function. */
export const viewOf = (stored: StoredDrop): Drop => ({
  id: stored.id,
  from: stored.sender,
  to: stored.recipient,
  kind: stored.kind,
  name: stored.name,
  size: stored.size,
  risky: stored.risky,
  note: stored.note,
  thread: stored.thread,
  status: stored.status,
  createdAt: stored.createdAt,
  expiresAt: stored.expiresAt,
  viewOnce: stored.viewOnce,
})

export interface ExpiredDrop {
  readonly id: string
  readonly artifact: string | null
  readonly recipient: string
  readonly targetKind: typeof TargetKind.Type
}

export const makeDropStore = Effect.fn('drop store open')(function* (sql: SqlClient.SqlClient) {
  // Created by the first drop call, not at boot: an installation that never drops has no tables.
  const ready = yield* Effect.cached(
    migrate({ plugin: 'drop', migrations }).pipe(
      Effect.provideService(SqlClient.SqlClient, sql),
      Effect.mapError(error => storage(error.message)),
    ),
  )
  const run = <A>(effect: Effect.Effect<A, unknown>): Effect.Effect<A, DropFailure> =>
    Effect.flatMap(ready, () =>
      effect.pipe(
        Effect.mapError(error => {
          const known = asDropFailure(error)
          return known ?? storage(messageOf(error))
        }),
      ),
    )

  const firstOf = (rows: ReadonlyArray<RawDrop>): Effect.Effect<StoredDrop | undefined, DropFailure> =>
    Effect.forEach(rows, toStored).pipe(Effect.map(stored => stored[0]))

  const find = (id: string) =>
    run(Effect.flatMap(sql`SELECT * FROM drops WHERE id = ${id}`, rows => Effect.flatMap(decodeSome(decodeRaw(rows), 'drop'), firstOf)))

  const read = (options: { readonly id: string; readonly recipient: string; readonly now: number }) =>
    run(
      Effect.flatMap(sql`SELECT * FROM drops WHERE id = ${options.id} AND recipient = ${options.recipient}`, rows =>
        Effect.flatMap(decodeSome(decodeRaw(rows), 'drop'), firstOf),
      ),
    )

  /** One statement that returns the row and deletes it: two concurrent one-time opens cannot both succeed. */
  const consume = (options: { readonly id: string; readonly recipient: string; readonly now: number }) =>
    run(
      Effect.flatMap(sql`DELETE FROM drops WHERE id = ${options.id} AND recipient = ${options.recipient} AND expires_at > ${options.now} RETURNING *`, rows =>
        Effect.flatMap(decodeSome(decodeRaw(rows), 'drop'), firstOf),
      ),
    )

  const removeExpired = (options: { readonly id: string; readonly now: number }) =>
    run(Effect.map(sql`DELETE FROM drops WHERE id = ${options.id} AND expires_at <= ${options.now} RETURNING id`, rows => rows.length > 0))

  const insert = (drop: StoredDrop) =>
    run(
      sql`INSERT INTO drops (id, recipient, sender, target_kind, kind, name, size, risky, media_type, thread, note, status, view_once, text, artifact, envelope, created_at, expires_at)
        VALUES (${drop.id}, ${drop.recipient}, ${drop.sender}, ${drop.targetKind}, ${drop.kind}, ${drop.name}, ${drop.size}, ${drop.risky ? 1 : 0}, ${drop.mediaType}, ${drop.thread}, ${drop.note}, ${drop.status}, ${drop.viewOnce ? 1 : 0}, ${drop.text}, ${drop.artifact}, ${drop.envelope === null ? null : JSON.stringify(drop.envelope)}, ${drop.createdAt}, ${drop.expiresAt})`,
    )

  const list = (options: { readonly owner: string; readonly box: 'inbox' | 'outbox'; readonly now: number; readonly limit: number }) =>
    run(
      options.box === 'inbox'
        ? Effect.flatMap(
            sql`SELECT * FROM drops WHERE recipient = ${options.owner} AND expires_at > ${options.now} ORDER BY created_at DESC LIMIT ${options.limit}`,
            rows => Effect.flatMap(decodeSome(decodeRaw(rows), 'drop'), decoded => Effect.forEach(decoded, toStored)),
          )
        : Effect.flatMap(
            sql`SELECT * FROM drops WHERE sender = ${options.owner} AND expires_at > ${options.now} ORDER BY created_at DESC LIMIT ${options.limit}`,
            rows => Effect.flatMap(decodeSome(decodeRaw(rows), 'drop'), decoded => Effect.forEach(decoded, toStored)),
          ),
    )

  /** What one sender still has queued for a peer, oldest first: the rows the outbox retries, never a whole table. */
  const queued = (options: { readonly owner: string; readonly now: number; readonly limit: number }) =>
    run(
      Effect.flatMap(
        sql`SELECT * FROM drops WHERE sender = ${options.owner} AND status = 'queued' AND target_kind = 'peer' AND expires_at > ${options.now} ORDER BY created_at ASC LIMIT ${options.limit}`,
        rows => Effect.flatMap(decodeSome(decodeRaw(rows), 'drop'), decoded => Effect.forEach(decoded, toStored)),
      ),
    )

  /** Expired rows go before their payload is readable: bounded so one call never sweeps an unbounded table. */
  const sweep = (options: { readonly now: number; readonly limit: number }) =>
    run(
      Effect.flatMap(
        sql`DELETE FROM drops WHERE id IN (SELECT id FROM drops WHERE expires_at <= ${options.now} LIMIT ${options.limit}) RETURNING id, artifact, recipient, target_kind`,
        rows => decodeSome(decodeExpired(rows), 'expired'),
      ),
    ).pipe(Effect.map(rows => rows.map((row): ExpiredDrop => ({ id: row.id, artifact: row.artifact, recipient: row.recipient, targetKind: row.target_kind }))))

  const setStatus = (options: { readonly id: string; readonly status: typeof DropStatus.Type; readonly clearPayload: boolean }) =>
    run(
      options.clearPayload
        ? sql`UPDATE drops SET status = ${options.status}, text = NULL, artifact = NULL, envelope = NULL WHERE id = ${options.id}`
        : sql`UPDATE drops SET status = ${options.status} WHERE id = ${options.id}`,
    )

  const clearEnvelope = (id: string) => run(sql`UPDATE drops SET envelope = NULL WHERE id = ${id}`)

  const putKey = (options: { readonly participant: string; readonly key: string; readonly now: number }) =>
    run(
      sql`INSERT INTO drop_keys (participant, key, registered_at) VALUES (${options.participant}, ${options.key}, ${options.now})
        ON CONFLICT (participant) DO UPDATE SET key = excluded.key, registered_at = excluded.registered_at`,
    )

  const keyOf = (participant: string) =>
    run(
      Effect.flatMap(sql`SELECT key FROM drop_keys WHERE participant = ${participant}`, rows =>
        Effect.map(decodeSome(decodeKeys(rows), 'key'), decoded => decoded[0]?.key),
      ),
    )

  /**
   * The insert and its bound are one step: a participant keeps the newest `dropEventKeep` rows, and the delete runs in
   * the same call, so a long-lived installation's audit trail can never grow without a ceiling.
   */
  const appendEvent = (event: {
    readonly drop: string
    readonly at: number
    readonly event: typeof DropEventKind.Type
    readonly actor: string
    readonly targetKind: typeof TargetKind.Type
  }) =>
    run(
      Effect.andThen(
        sql`INSERT INTO drop_events (drop_id, at, event, actor, target_kind) VALUES (${event.drop}, ${event.at}, ${event.event}, ${event.actor}, ${event.targetKind})`,
        sql`DELETE FROM drop_events WHERE actor = ${event.actor} AND id NOT IN (
          SELECT id FROM drop_events WHERE actor = ${event.actor} ORDER BY id DESC LIMIT ${dropEventKeep}
        )`,
      ),
    )

  const events = (options: { readonly drop?: string | undefined; readonly limit: number }) =>
    run(
      Effect.flatMap(
        options.drop === undefined
          ? sql`SELECT id, drop_id, at, event, actor, target_kind FROM drop_events ORDER BY id DESC LIMIT ${options.limit}`
          : sql`SELECT id, drop_id, at, event, actor, target_kind FROM drop_events WHERE drop_id = ${options.drop} ORDER BY id DESC LIMIT ${options.limit}`,
        rows => decodeSome(decodeRawEvents(rows), 'event'),
      ),
    ).pipe(
      Effect.map(rows => rows.map(row => ({ id: row.id, drop: row.drop_id, at: row.at, event: row.event, actor: row.actor, targetKind: row.target_kind }))),
    )

  return { find, read, consume, removeExpired, insert, list, queued, sweep, setStatus, clearEnvelope, putKey, keyOf, appendEvent, events }
})

export type DropStore = Effect.Success<ReturnType<typeof makeDropStore>>
