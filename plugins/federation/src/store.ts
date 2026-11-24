import { type Migration, migrate } from '@maocode/storage-sqlite'
import { Effect, Schema } from 'effect'
import { SqlClient } from 'effect/sql'
import type { SqlError } from 'effect/sql/SqlError'
import { FederationStorageFailure, SignedCapability, SignedHostRecord } from './contracts.ts'
import { KeyIdentities, type KeyIdentity } from './identity.ts'
const tables = [
  'CREATE TABLE IF NOT EXISTS identities (name TEXT PRIMARY KEY, did TEXT NOT NULL UNIQUE, seed BLOB NOT NULL)',
  'CREATE TABLE IF NOT EXISTS host_records (resource TEXT PRIMARY KEY, version INTEGER NOT NULL, signed TEXT NOT NULL)',
  'CREATE TABLE IF NOT EXISTS held_capabilities (resource TEXT NOT NULL, grantee TEXT NOT NULL, signed TEXT NOT NULL, PRIMARY KEY (resource, grantee))',
  'CREATE TABLE IF NOT EXISTS revocations (capability_id TEXT PRIMARY KEY, resource TEXT NOT NULL)',
]

/** This plugin's own tables. Threads and messages belong to `@maocode/threads`; federation never owns thread rows. */
export const migrations: ReadonlyArray<Migration> = [
  {
    id: '001-federation',
    run: Effect.flatMap(Effect.service(SqlClient.SqlClient), sql =>
      Effect.forEach(tables, statement => sql.unsafe(statement), { discard: true, concurrency: 1 }),
    ),
  },
]

const SeedRow = Schema.Struct({ seed: Schema.Uint8Array })
const SignedRow = Schema.Struct({ signed: Schema.String })
const IdRow = Schema.Struct({ capability_id: Schema.String })

import { rowFailure, storageFailure } from './storage-errors.ts'

const signedFailure = (error: Schema.SchemaError) =>
  new FederationStorageFailure({
    message: `a stored federation record does not decode: ${error.message}`,
    hint: 'the database was written by another version of this plugin; restart on the matching version or restore a backup',
  })

const failStorage = <A>(effect: Effect.Effect<A, SqlError>) => effect.pipe(Effect.mapError(storageFailure))

const first = <A>(rows: ReadonlyArray<A>): A | undefined => rows[0]

const decodeSeed = (rows: ReadonlyArray<unknown>) =>
  Effect.gen(function* () {
    const row = first(rows)
    if (row === undefined) return undefined
    return (yield* Schema.decodeUnknownEffect(SeedRow)(row).pipe(Effect.mapError(rowFailure))).seed
  })

const decodeSignedHostRecord = (rows: ReadonlyArray<unknown>) =>
  Effect.gen(function* () {
    const row = first(rows)
    if (row === undefined) return undefined
    const signed = (yield* Schema.decodeUnknownEffect(SignedRow)(row).pipe(Effect.mapError(rowFailure))).signed
    return yield* Schema.decodeUnknownEffect(Schema.fromJsonString(SignedHostRecord))(signed).pipe(Effect.mapError(signedFailure))
  })

const decodeSignedCapability = (rows: ReadonlyArray<unknown>) =>
  Effect.gen(function* () {
    const row = first(rows)
    if (row === undefined) return undefined
    return yield* decodeCapabilityRow(row)
  })

const decodeCapabilityRow = (row: unknown) =>
  Effect.gen(function* () {
    const signed = (yield* Schema.decodeUnknownEffect(SignedRow)(row).pipe(Effect.mapError(rowFailure))).signed
    return yield* Schema.decodeUnknownEffect(Schema.fromJsonString(SignedCapability))(signed).pipe(Effect.mapError(signedFailure))
  })

const encodeHostRecord = Schema.encodeSync(Schema.fromJsonString(SignedHostRecord))
const encodeCapability = Schema.encodeSync(Schema.fromJsonString(SignedCapability))

/** Federation state on one installation's own sqlite file: its keys, capability grants it holds, host records, revocations. */
export const makeFederationStore = (options: { readonly sql: SqlClient.SqlClient; readonly identities: KeyIdentities['Service'] }) => {
  const sql = options.sql
  const identities = options.identities

  return {
    /** Create a key on first use, then always restore the same one: the did is stable for the life of the database. */
    identity: (name: string) =>
      Effect.gen(function* () {
        const known = yield* decodeSeed(yield* failStorage(sql`SELECT seed FROM identities WHERE name = ${name}`))
        if (known !== undefined) return yield* identities.restore(known)
        const created = yield* identities.generate
        yield* failStorage(sql`INSERT OR IGNORE INTO identities (name, did, seed) VALUES (${name}, ${created.did}, ${created.seed})`)
        // A concurrent call may have won the insert; the stored seed is the identity everyone will use.
        const stored = yield* decodeSeed(yield* failStorage(sql`SELECT seed FROM identities WHERE name = ${name}`))
        return yield* identities.restore(stored ?? created.seed)
      }),
    identityByDid: (did: string) =>
      Effect.gen(function* () {
        const seed = yield* decodeSeed(yield* failStorage(sql`SELECT seed FROM identities WHERE did = ${did}`))
        return seed === undefined ? undefined : yield* identities.restore(seed)
      }),
    hostRecord: (resource: string) =>
      Effect.gen(function* () {
        const rows = yield* failStorage(sql`SELECT signed FROM host_records WHERE resource = ${resource}`)
        return yield* decodeSignedHostRecord(rows)
      }),
    saveHostRecord: (signed: SignedHostRecord) =>
      failStorage(
        sql`INSERT OR REPLACE INTO host_records (resource, version, signed) VALUES (${signed.record.resource}, ${signed.record.version}, ${encodeHostRecord(signed)})`,
      ).pipe(Effect.asVoid),
    clearHostRecord: (resource: string) => failStorage(sql`DELETE FROM host_records WHERE resource = ${resource}`).pipe(Effect.asVoid),
    revoke: (options: { readonly resource: string; readonly capabilityId: string }) =>
      failStorage(sql`INSERT OR IGNORE INTO revocations (capability_id, resource) VALUES (${options.capabilityId}, ${options.resource})`).pipe(Effect.asVoid),
    isRevoked: (capabilityId: string) =>
      failStorage(sql`SELECT 1 FROM revocations WHERE capability_id = ${capabilityId}`).pipe(Effect.map(rows => rows.length > 0)),
    revokedFor: (resource: string) =>
      failStorage(sql`SELECT capability_id FROM revocations WHERE resource = ${resource}`).pipe(
        Effect.flatMap(rows => Schema.decodeUnknownEffect(Schema.Array(IdRow))(rows).pipe(Effect.mapError(rowFailure))),
        Effect.map(rows => rows.map(row => row.capability_id)),
      ),
    holdCapability: (signed: SignedCapability) =>
      failStorage(
        sql`INSERT OR REPLACE INTO held_capabilities (resource, grantee, signed) VALUES (${signed.capability.resource}, ${signed.capability.grantee}, ${encodeCapability(signed)})`,
      ).pipe(Effect.asVoid),
    heldCapability: (options: { readonly resource: string; readonly grantee: string }): Effect.Effect<SignedCapability | undefined, FederationStorageFailure> =>
      Effect.gen(function* () {
        const rows = yield* failStorage(sql`SELECT signed FROM held_capabilities WHERE resource = ${options.resource} AND grantee = ${options.grantee}`)
        return yield* decodeSignedCapability(rows)
      }),
    /** Every capability granted to a participant whose key lives here, in resource order. */
    heldCapabilities: (): Effect.Effect<ReadonlyArray<SignedCapability>, FederationStorageFailure> =>
      failStorage(sql`SELECT signed FROM held_capabilities ORDER BY resource`).pipe(Effect.flatMap(rows => Effect.forEach(rows, decodeCapabilityRow))),
  }
}

export type FederationStore = ReturnType<typeof makeFederationStore>

/** Restores the installation key, creating it on first start. Its did is the installation id and the first half of every resource id. */
export const installationIdentity = (store: FederationStore): Effect.Effect<KeyIdentity, FederationStorageFailure> => store.identity('installation')

/**
 * The installation key on this installation's own sqlite file, for plugins that sign as the installation without loading
 * federation (the relay host). Applies federation's migrations first, so the key is the same one federation uses.
 */
export const loadInstallationIdentity: Effect.Effect<KeyIdentity, FederationStorageFailure | SqlError, SqlClient.SqlClient | KeyIdentities> = Effect.gen(
  function* () {
    yield* migrate({ plugin: 'federation', migrations })
    return yield* installationIdentity(makeFederationStore({ sql: yield* SqlClient.SqlClient, identities: yield* KeyIdentities }))
  },
)
