import { SqliteClient } from '@effect/sql-sqlite-node'
import { Context, Effect, Layer, Schema } from 'effect'
import type { SqlError } from 'effect/sql'
import {
  type Message,
  type ParticipantRef,
  ParticipantRef as ParticipantRefSchema,
  SignedCapability,
  SignedHostRecord,
  type ThreadBundle,
} from './contracts.ts'
import { KeyIdentities } from './identity.ts'

const schema = [
  'create table if not exists identities (name text primary key, did text not null unique, seed blob not null)',
  'create table if not exists threads (resource text primary key, title text not null, next_seq integer not null, moved_to text)',
  `create table if not exists messages (
    resource text not null, seq integer not null, author text not null, text text not null, correlation_id text not null, at real not null,
    primary key (resource, seq)
  )`,
  'create table if not exists revocations (capability_id text primary key, resource text not null)',
  'create table if not exists held_capabilities (resource text not null, grantee text not null, signed text not null, primary key (resource, grantee))',
  'create table if not exists host_records (resource text primary key, version integer not null, signed text not null)',
]

const IdentityRow = Schema.Struct({ seed: Schema.Uint8Array })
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

/** A storage failure is a defect here, as a throwing synchronous driver call was before. */
const orDie = <A>(effect: Effect.Effect<A, SqlError.SqlError>): Effect.Effect<A> => Effect.orDie(effect)

/** One sqlite file per installation; nothing here is ever shared with another installation. */
export const openStore = (path: string) =>
  Effect.gen(function* () {
    const identities = yield* KeyIdentities
    const sql = Context.get(yield* Layer.build(SqliteClient.layer({ filename: path })), SqliteClient.SqliteClient)
    yield* orDie(Effect.forEach(schema, statement => sql.unsafe(statement), { discard: true }))

    const first = <A>(rows: ReadonlyArray<A>): A | undefined => rows[0]

    const thread = (resource: string) =>
      sql`select title, next_seq, moved_to from threads where resource = ${resource}`.pipe(
        Effect.map((rows): ThreadState | undefined => {
          const row = first(rows)
          if (row === undefined) return undefined
          const decoded = decodeThreadRow(row)
          return { title: decoded.title, nextSeq: decoded.next_seq, movedTo: decoded.moved_to === null ? undefined : decodeHostRecord(decoded.moved_to) }
        }),
      )

    const listMessages = (resource: string, after: number) =>
      sql`select * from messages where resource = ${resource} and seq > ${after} order by seq`.pipe(
        Effect.map((rows): ReadonlyArray<Message> => rows.map(row => toMessage(decodeMessageRow(row)))),
      )

    const insertMessage = (message: Message) =>
      sql`insert into messages (resource, seq, author, text, correlation_id, at) values (${message.resource}, ${message.seq}, ${encodeAuthor(message.author)}, ${message.text}, ${message.correlationId}, ${message.at})`

    const insertRevocation = (options: { readonly resource: string; readonly capabilityId: string }) =>
      sql`insert or ignore into revocations (capability_id, resource) values (${options.capabilityId}, ${options.resource})`

    return {
      identity: (name: string) =>
        orDie(
          Effect.gen(function* () {
            const row = first(yield* sql`select seed from identities where name = ${name}`)
            if (row !== undefined) return yield* identities.restore(decodeIdentityRow(row).seed)
            const created = yield* identities.generate
            yield* sql`insert into identities (name, did, seed) values (${name}, ${created.did}, ${created.seed})`
            return created
          }),
        ),
      identityByDid: (did: string) =>
        orDie(
          Effect.gen(function* () {
            const row = first(yield* sql`select seed from identities where did = ${did}`)
            return row === undefined ? undefined : yield* identities.restore(decodeIdentityRow(row).seed)
          }),
        ),
      createThread: (options: { readonly resource: string; readonly title: string }) =>
        orDie(sql`insert into threads (resource, title, next_seq) values (${options.resource}, ${options.title}, 1)`),
      thread: (resource: string) => orDie(thread(resource)),
      append: (options: { readonly resource: string; readonly author: ParticipantRef; readonly text: string; readonly correlationId: string }) =>
        orDie(
          sql.withTransaction(
            Effect.gen(function* () {
              const state = yield* thread(options.resource)
              if (state === undefined) return { _tag: 'Missing' } satisfies AppendResult
              if (state.movedTo !== undefined) return { _tag: 'Moved', host: state.movedTo } satisfies AppendResult
              const seq = decodeSeqRow(
                first(yield* sql`update threads set next_seq = next_seq + 1 where resource = ${options.resource} returning next_seq - 1 as seq`),
              ).seq
              const message: Message = {
                resource: options.resource,
                seq,
                author: options.author,
                text: options.text,
                correlationId: options.correlationId,
                at: Date.now(),
              }
              yield* insertMessage(message)
              return { _tag: 'Appended', message } satisfies AppendResult
            }),
          ),
        ),
      listMessages: (options: { readonly resource: string; readonly after?: number }) => orDie(listMessages(options.resource, options.after ?? 0)),
      messageCount: orDie(sql`select count(*) as count from messages`.pipe(Effect.map(rows => decodeCountRow(first(rows)).count))),
      markMoved: (options: { readonly resource: string; readonly host: SignedHostRecord | undefined }) =>
        orDie(sql`update threads set moved_to = ${options.host === undefined ? null : encodeHostRecord(options.host)} where resource = ${options.resource}`),
      importThread: (bundle: ThreadBundle) =>
        orDie(
          sql.withTransaction(
            Effect.gen(function* () {
              const resource = bundle.host.record.resource
              yield* sql`insert or replace into threads (resource, title, next_seq, moved_to) values (${resource}, ${bundle.title}, ${bundle.nextSeq}, null)`
              yield* sql`delete from messages where resource = ${resource}`
              for (const message of bundle.messages) yield* insertMessage({ ...message, resource })
              for (const capabilityId of bundle.revoked) yield* insertRevocation({ resource, capabilityId })
            }),
          ),
        ),
      revoke: (options: { readonly resource: string; readonly capabilityId: string }) => orDie(insertRevocation(options)),
      isRevoked: (capabilityId: string) =>
        orDie(sql`select 1 from revocations where capability_id = ${capabilityId}`.pipe(Effect.map(rows => rows.length > 0))),
      revokedFor: (resource: string) =>
        orDie(
          sql`select capability_id from revocations where resource = ${resource}`.pipe(Effect.map(rows => rows.map(row => decodeIdRow(row).capability_id))),
        ),
      holdCapability: (signed: SignedCapability) =>
        orDie(
          sql`insert or replace into held_capabilities (resource, grantee, signed) values (${signed.capability.resource}, ${signed.capability.grantee}, ${encodeCapability(signed)})`,
        ),
      heldCapability: (options: { readonly resource: string; readonly grantee: string }) =>
        orDie(
          sql`select signed from held_capabilities where resource = ${options.resource} and grantee = ${options.grantee}`.pipe(
            Effect.map(rows => {
              const row = first(rows)
              return row === undefined ? undefined : decodeCapability(decodeSignedRow(row).signed)
            }),
          ),
        ),
      hostRecord: (resource: string) =>
        orDie(
          sql`select signed from host_records where resource = ${resource}`.pipe(
            Effect.map(rows => {
              const row = first(rows)
              return row === undefined ? undefined : decodeHostRecord(decodeSignedRow(row).signed)
            }),
          ),
        ),
      saveHostRecord: (signed: SignedHostRecord) =>
        orDie(
          sql`insert or replace into host_records (resource, version, signed) values (${signed.record.resource}, ${signed.record.version}, ${encodeHostRecord(signed)})`,
        ),
    }
  })

export type Store = Effect.Success<ReturnType<typeof openStore>>
