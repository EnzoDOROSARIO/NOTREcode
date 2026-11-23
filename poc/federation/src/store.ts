import { DatabaseSync } from 'node:sqlite'
import { Effect, Schema } from 'effect'
import {
  type Message,
  type ParticipantRef,
  ParticipantRef as ParticipantRefSchema,
  SignedCapability,
  SignedHostRecord,
  type ThreadBundle,
} from './contracts.ts'
import { type KeyIdentity, KeyIdentities } from './identity.ts'

const schema = `
create table if not exists identities (name text primary key, did text not null unique, pkcs8 blob not null);
create table if not exists threads (resource text primary key, title text not null, next_seq integer not null, moved_to text);
create table if not exists messages (
  resource text not null, seq integer not null, author text not null, text text not null, correlation_id text not null, at real not null,
  primary key (resource, seq)
);
create table if not exists revocations (capability_id text primary key, resource text not null);
create table if not exists held_capabilities (resource text not null, grantee text not null, signed text not null, primary key (resource, grantee));
create table if not exists host_records (resource text primary key, version integer not null, signed text not null);
`

const IdentityRow = Schema.Struct({ pkcs8: Schema.Uint8Array })
const ThreadRow = Schema.Struct({ title: Schema.String, next_seq: Schema.Int, moved_to: Schema.NullOr(Schema.String) })
const MessageRow = Schema.Struct({
  resource: Schema.String,
  seq: Schema.Int,
  author: Schema.String,
  text: Schema.String,
  correlation_id: Schema.String,
  at: Schema.Number,
})
const SignedRow = Schema.Struct({ signed: Schema.String })
const SeqRow = Schema.Struct({ seq: Schema.Int })
const CountRow = Schema.Struct({ count: Schema.Int })
const IdRow = Schema.Struct({ capability_id: Schema.String })

const decodeIdentityRow = Schema.decodeUnknownSync(IdentityRow)
const decodeThreadRow = Schema.decodeUnknownSync(ThreadRow)
const decodeMessageRow = Schema.decodeUnknownSync(MessageRow)
const decodeSignedRow = Schema.decodeUnknownSync(SignedRow)
const decodeSeqRow = Schema.decodeUnknownSync(SeqRow)
const decodeCountRow = Schema.decodeUnknownSync(CountRow)
const decodeIdRow = Schema.decodeUnknownSync(IdRow)
const decodeAuthor = Schema.decodeUnknownSync(Schema.fromJsonString(ParticipantRefSchema))
const encodeAuthor = Schema.encodeSync(Schema.fromJsonString(ParticipantRefSchema))
const decodeHostRecord = Schema.decodeUnknownSync(Schema.fromJsonString(SignedHostRecord))
const encodeHostRecord = Schema.encodeSync(Schema.fromJsonString(SignedHostRecord))
const decodeCapability = Schema.decodeUnknownSync(Schema.fromJsonString(SignedCapability))
const encodeCapability = Schema.encodeSync(Schema.fromJsonString(SignedCapability))

const toMessage = (row: typeof MessageRow.Type): Message => ({
  resource: row.resource,
  seq: row.seq,
  author: decodeAuthor(row.author),
  text: row.text,
  correlationId: row.correlation_id,
  at: row.at,
})

export interface ThreadState {
  readonly title: string
  readonly nextSeq: number
  readonly movedTo: SignedHostRecord | undefined
}

export type AppendResult =
  | { readonly _tag: 'Appended'; readonly message: Message }
  | { readonly _tag: 'Missing' }
  | { readonly _tag: 'Moved'; readonly host: SignedHostRecord }

/** One node:sqlite file per installation; nothing here is ever shared with another installation. */
export const openStore = (path: string) =>
  Effect.gen(function* () {
    const db = yield* Effect.acquireRelease(
      Effect.sync(() => {
        const database = new DatabaseSync(path)
        database.exec('pragma journal_mode = wal;')
        database.exec(schema)
        return database
      }),
      database => Effect.sync(() => database.close()),
    )
    const transaction = <A>(body: () => A): A => {
      db.exec('begin immediate')
      try {
        const result = body()
        db.exec('commit')
        return result
      } catch (error) {
        db.exec('rollback')
        throw error
      }
    }

    const thread = (resource: string): ThreadState | undefined => {
      const row = db.prepare('select title, next_seq, moved_to from threads where resource = ?').get(resource)
      if (row === undefined) return undefined
      const decoded = decodeThreadRow(row)
      return { title: decoded.title, nextSeq: decoded.next_seq, movedTo: decoded.moved_to === null ? undefined : decodeHostRecord(decoded.moved_to) }
    }

    const listMessages = (resource: string, after: number): ReadonlyArray<Message> =>
      db
        .prepare('select * from messages where resource = ? and seq > ? order by seq')
        .all(resource, after)
        .map(row => toMessage(decodeMessageRow(row)))

    return {
      identity: (name: string) =>
        Effect.sync((): KeyIdentity => {
          const row = db.prepare('select pkcs8 from identities where name = ?').get(name)
          if (row !== undefined) return KeyIdentities.restore(decodeIdentityRow(row).pkcs8)
          const created = KeyIdentities.generate()
          db.prepare('insert into identities (name, did, pkcs8) values (?, ?, ?)').run(name, created.did, created.privateKeyPkcs8)
          return created
        }),
      identityByDid: (did: string) =>
        Effect.sync((): KeyIdentity | undefined => {
          const row = db.prepare('select pkcs8 from identities where did = ?').get(did)
          return row === undefined ? undefined : KeyIdentities.restore(decodeIdentityRow(row).pkcs8)
        }),
      createThread: (options: { readonly resource: string; readonly title: string }) =>
        Effect.sync(() => db.prepare('insert into threads (resource, title, next_seq) values (?, ?, 1)').run(options.resource, options.title)),
      thread: (resource: string) => Effect.sync(() => thread(resource)),
      append: (options: { readonly resource: string; readonly author: ParticipantRef; readonly text: string; readonly correlationId: string }) =>
        Effect.sync(() =>
          transaction((): AppendResult => {
            const state = thread(options.resource)
            if (state === undefined) return { _tag: 'Missing' }
            if (state.movedTo !== undefined) return { _tag: 'Moved', host: state.movedTo }
            const seq = decodeSeqRow(
              db.prepare('update threads set next_seq = next_seq + 1 where resource = ? returning next_seq - 1 as seq').get(options.resource),
            ).seq
            const message: Message = {
              resource: options.resource,
              seq,
              author: options.author,
              text: options.text,
              correlationId: options.correlationId,
              at: Date.now(),
            }
            db.prepare('insert into messages (resource, seq, author, text, correlation_id, at) values (?, ?, ?, ?, ?, ?)').run(
              message.resource,
              message.seq,
              encodeAuthor(message.author),
              message.text,
              message.correlationId,
              message.at,
            )
            return { _tag: 'Appended', message }
          }),
        ),
      listMessages: (options: { readonly resource: string; readonly after?: number }) => Effect.sync(() => listMessages(options.resource, options.after ?? 0)),
      messageCount: Effect.sync(() => decodeCountRow(db.prepare('select count(*) as count from messages').get()).count),
      markMoved: (options: { readonly resource: string; readonly host: SignedHostRecord | undefined }) =>
        Effect.sync(() =>
          db
            .prepare('update threads set moved_to = ? where resource = ?')
            .run(options.host === undefined ? null : encodeHostRecord(options.host), options.resource),
        ),
      importThread: (bundle: ThreadBundle) =>
        Effect.sync(() =>
          transaction(() => {
            const resource = bundle.host.record.resource
            db.prepare('insert or replace into threads (resource, title, next_seq, moved_to) values (?, ?, ?, null)').run(
              resource,
              bundle.title,
              bundle.nextSeq,
            )
            db.prepare('delete from messages where resource = ?').run(resource)
            const insert = db.prepare('insert into messages (resource, seq, author, text, correlation_id, at) values (?, ?, ?, ?, ?, ?)')
            for (const message of bundle.messages) {
              insert.run(resource, message.seq, encodeAuthor(message.author), message.text, message.correlationId, message.at)
            }
            for (const capabilityId of bundle.revoked)
              db.prepare('insert or ignore into revocations (capability_id, resource) values (?, ?)').run(capabilityId, resource)
          }),
        ),
      revoke: (options: { readonly resource: string; readonly capabilityId: string }) =>
        Effect.sync(() => db.prepare('insert or ignore into revocations (capability_id, resource) values (?, ?)').run(options.capabilityId, options.resource)),
      isRevoked: (capabilityId: string) => Effect.sync(() => db.prepare('select 1 from revocations where capability_id = ?').get(capabilityId) !== undefined),
      revokedFor: (resource: string) =>
        Effect.sync(() =>
          db
            .prepare('select capability_id from revocations where resource = ?')
            .all(resource)
            .map(row => decodeIdRow(row).capability_id),
        ),
      holdCapability: (signed: SignedCapability) =>
        Effect.sync(() =>
          db
            .prepare('insert or replace into held_capabilities (resource, grantee, signed) values (?, ?, ?)')
            .run(signed.capability.resource, signed.capability.grantee, encodeCapability(signed)),
        ),
      heldCapability: (options: { readonly resource: string; readonly grantee: string }) =>
        Effect.sync(() => {
          const row = db.prepare('select signed from held_capabilities where resource = ? and grantee = ?').get(options.resource, options.grantee)
          return row === undefined ? undefined : decodeCapability(decodeSignedRow(row).signed)
        }),
      hostRecord: (resource: string) =>
        Effect.sync(() => {
          const row = db.prepare('select signed from host_records where resource = ?').get(resource)
          return row === undefined ? undefined : decodeHostRecord(decodeSignedRow(row).signed)
        }),
      saveHostRecord: (signed: SignedHostRecord) =>
        Effect.sync(() =>
          db
            .prepare('insert or replace into host_records (resource, version, signed) values (?, ?, ?)')
            .run(signed.record.resource, signed.record.version, encodeHostRecord(signed)),
        ),
    }
  })

export type Store = Effect.Success<ReturnType<typeof openStore>>
