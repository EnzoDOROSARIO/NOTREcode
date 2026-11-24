import type { Migration } from '@maocode/storage-sqlite'
import { transaction } from '@maocode/storage-sqlite'
import { Clock, Effect, Schema } from 'effect'
import { Digest, SecureRandom } from 'effect/crypto'
import { Base64Url } from 'effect/encoding'
import { SqlClient } from 'effect/sql'
import { type Device, RelayFailure } from './contracts.ts'

const tables = [
  'CREATE TABLE IF NOT EXISTS relay_devices (id TEXT PRIMARY KEY, did TEXT NOT NULL UNIQUE, name TEXT NOT NULL, token_hash TEXT NOT NULL UNIQUE, expose TEXT NOT NULL, created_at INTEGER NOT NULL, last_seen_at INTEGER, revoked_at INTEGER)',
  'CREATE TABLE IF NOT EXISTS relay_pairings (id TEXT PRIMARY KEY, secret BLOB NOT NULL, expose TEXT NOT NULL, expires_at INTEGER NOT NULL, attempts INTEGER NOT NULL DEFAULT 0)',
]

export const migrations: ReadonlyArray<Migration> = [
  {
    id: '001-relay',
    run: Effect.flatMap(Effect.service(SqlClient.SqlClient), sql =>
      Effect.forEach(tables, statement => sql.unsafe(statement), { discard: true, concurrency: 1 }),
    ),
  },
]

/** A pairing whose secret failed this many handshakes is burned: a relay guessing secrets gets nowhere. */
const maxPairingAttempts = 5

const DeviceRow = Schema.Struct({
  id: Schema.String,
  did: Schema.String,
  name: Schema.String,
  expose: Schema.fromJsonString(Schema.Array(Schema.String)),
  created_at: Schema.Number,
  last_seen_at: Schema.NullOr(Schema.Number),
  revoked_at: Schema.NullOr(Schema.Number),
})
const decodeDevices = Schema.decodeUnknownEffect(Schema.Array(DeviceRow))
const PairingRow = Schema.Struct({ secret: Schema.Uint8Array, expose: Schema.fromJsonString(Schema.Array(Schema.String)), expires_at: Schema.Number })
const decodePairings = Schema.decodeUnknownEffect(Schema.Array(PairingRow))
const CountRow = Schema.Array(Schema.Struct({ count: Schema.Number }))
const decodeCount = Schema.decodeUnknownEffect(CountRow)

const deviceOf = (row: typeof DeviceRow.Type): Device => ({
  id: row.id,
  did: row.did,
  name: row.name,
  expose: row.expose,
  createdAt: row.created_at,
  lastSeenAt: row.last_seen_at,
  revokedAt: row.revoked_at,
})

const storageFailure = (cause: { readonly message: string }) =>
  new RelayFailure({ message: `relay storage failed: ${cause.message}`, hint: 'Check that the installation database is writable, then retry.' })

const randomId = (prefix: string, bytes: number) =>
  Effect.flatMap(Effect.service(SecureRandom.SecureRandom), random => Effect.map(random.randomBytes(bytes), raw => `${prefix}${Base64Url.encode(raw)}`))

const hashToken = (token: string) =>
  Effect.flatMap(Effect.service(Digest.Digest), digest =>
    Effect.map(Effect.orDie(digest.digest(Digest.sha256, new TextEncoder().encode(token))), raw => Base64Url.encode(raw)),
  )

/** Devices and pending pairings on the installation's own sqlite file, shared by `mao pair` and the serving process. */
export const makeDeviceStore = (sql: SqlClient.SqlClient) => {
  const run = <A, E extends { readonly message: string }, R>(effect: Effect.Effect<A, E, R>) => Effect.mapError(effect, storageFailure)

  const createPairing = Effect.fn('relay pairing create')(function* (options: { readonly expose: ReadonlyArray<string>; readonly ttlMs: number }) {
    const random = yield* SecureRandom.SecureRandom
    const id = yield* randomId('p_', 12)
    const secret = yield* random.randomBytes(32)
    const now = yield* Clock.currentTimeMillis
    const expiresAt = now + options.ttlMs
    yield* run(sql`DELETE FROM relay_pairings WHERE expires_at < ${now}`)
    yield* run(sql`INSERT INTO relay_pairings (id, secret, expose, expires_at) VALUES (${id}, ${secret}, ${JSON.stringify(options.expose)}, ${expiresAt})`)
    return { id, secret: Base64Url.encode(secret), expiresAt }
  })

  /** The secret of a live pairing; counts the attempt, so a pairing burns after `maxPairingAttempts` handshakes. */
  const pairingSecret = Effect.fn('relay pairing secret')(function* (id: string) {
    const now = yield* Clock.currentTimeMillis
    const rows = yield* run(
      sql`SELECT secret, expose, expires_at FROM relay_pairings WHERE id = ${id} AND expires_at >= ${now} AND attempts < ${maxPairingAttempts}`.pipe(
        Effect.flatMap(decodePairings),
      ),
    )
    const row = rows[0]
    if (row === undefined) return undefined
    yield* run(sql`UPDATE relay_pairings SET attempts = attempts + 1 WHERE id = ${id}`)
    return row.secret
  })

  /** Consumes the pairing and registers the device in one transaction: a secret pairs exactly one device. */
  const completePairing = Effect.fn('relay pairing complete')(function* (options: { readonly pairing: string; readonly did: string; readonly name: string }) {
    const random = yield* SecureRandom.SecureRandom
    const token = `mrt_${Base64Url.encode(yield* random.randomBytes(32))}`
    const tokenHash = yield* hashToken(token)
    const id = yield* randomId('dev_', 9)
    const now = yield* Clock.currentTimeMillis
    const device = yield* transaction(
      Effect.gen(function* () {
        const rows = yield* sql`SELECT secret, expose, expires_at FROM relay_pairings WHERE id = ${options.pairing} AND expires_at >= ${now}`.pipe(
          Effect.flatMap(decodePairings),
        )
        const pairing = rows[0]
        if (pairing === undefined) return undefined
        yield* sql`DELETE FROM relay_pairings WHERE id = ${options.pairing}`
        yield* sql`DELETE FROM relay_devices WHERE did = ${options.did}`
        yield* sql`INSERT INTO relay_devices (id, did, name, token_hash, expose, created_at) VALUES (${id}, ${options.did}, ${options.name}, ${tokenHash}, ${JSON.stringify(pairing.expose)}, ${now})`
        const device: Device = { id, did: options.did, name: options.name, expose: pairing.expose, createdAt: now, lastSeenAt: null, revokedAt: null }
        return device
      }),
    ).pipe(Effect.provideService(SqlClient.SqlClient, sql), Effect.mapError(storageFailure))
    return device === undefined ? undefined : { device, token }
  })

  const select = (where: 'did' | 'id' | 'token_hash', value: string) =>
    run(
      sql`SELECT id, did, name, expose, created_at, last_seen_at, revoked_at FROM relay_devices WHERE ${sql(where)} = ${value}`.pipe(
        Effect.flatMap(decodeDevices),
      ),
    ).pipe(Effect.map(rows => (rows[0] === undefined ? undefined : deviceOf(rows[0]))))

  return {
    createPairing,
    pairingSecret,
    completePairing,
    byDid: (did: string) => select('did', did),
    byId: (id: string) => select('id', id),
    /** The device a token belongs to, when it is still active. */
    byToken: (token: string) => Effect.flatMap(hashToken(token), hash => select('token_hash', hash)),
    touch: (id: string) => Effect.flatMap(Clock.currentTimeMillis, now => run(sql`UPDATE relay_devices SET last_seen_at = ${now} WHERE id = ${id}`)),
    list: (includeRevoked: boolean) =>
      run(
        (includeRevoked
          ? sql`SELECT id, did, name, expose, created_at, last_seen_at, revoked_at FROM relay_devices ORDER BY created_at DESC`
          : sql`SELECT id, did, name, expose, created_at, last_seen_at, revoked_at FROM relay_devices WHERE revoked_at IS NULL ORDER BY created_at DESC`
        ).pipe(Effect.flatMap(decodeDevices)),
      ).pipe(Effect.map(rows => rows.map(deviceOf))),
    revoke: (id: string) =>
      Effect.flatMap(Clock.currentTimeMillis, now => run(sql`UPDATE relay_devices SET revoked_at = COALESCE(revoked_at, ${now}) WHERE id = ${id}`)),
    counts: run(
      Effect.all({
        devices: sql`SELECT COUNT(*) AS count FROM relay_devices WHERE revoked_at IS NULL`.pipe(Effect.flatMap(decodeCount)),
        pairings: Effect.flatMap(Clock.currentTimeMillis, now =>
          sql`SELECT COUNT(*) AS count FROM relay_pairings WHERE expires_at >= ${now}`.pipe(Effect.flatMap(decodeCount)),
        ),
      }),
    ).pipe(Effect.map(counts => ({ devices: counts.devices[0]?.count ?? 0, pairings: counts.pairings[0]?.count ?? 0 }))),
  }
}

export type DeviceStore = ReturnType<typeof makeDeviceStore>
