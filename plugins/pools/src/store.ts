import { type Migration, migrate } from '@maocode/storage-sqlite'
import { Effect, Schema } from 'effect'
import { SqlClient } from 'effect/sql'
import { Capacity, type Lease, LeaseLimits, type Member, type Offer, Pool, PoolsFailure, Reciprocity, type Receipt, ReceiptBody } from './contracts.ts'

export const migrations: ReadonlyArray<Migration> = [
  {
    id: '001-pools',
    run: Effect.flatMap(Effect.service(SqlClient.SqlClient), sql =>
      Effect.all(
        [
          sql`CREATE TABLE pools (id TEXT PRIMARY KEY, resource TEXT, name TEXT NOT NULL, coordinator TEXT NOT NULL, owner TEXT NOT NULL, agent TEXT,
            policy TEXT NOT NULL, reciprocity TEXT, max_lease_ms INTEGER NOT NULL, created_at INTEGER NOT NULL)`,
          sql`CREATE TABLE pool_remotes (resource TEXT PRIMARY KEY, pool TEXT NOT NULL, joined_at INTEGER NOT NULL)`,
          sql`CREATE TABLE pool_members (pool TEXT NOT NULL, member TEXT NOT NULL, installation TEXT, joined_at INTEGER NOT NULL, left_at INTEGER,
            PRIMARY KEY (pool, member)) WITHOUT ROWID`,
          sql`CREATE TABLE pool_offers (id TEXT PRIMARY KEY, pool TEXT NOT NULL, owner TEXT NOT NULL, installation TEXT NOT NULL, capacity TEXT NOT NULL,
            concurrency INTEGER NOT NULL, price REAL NOT NULL, state TEXT NOT NULL, warning TEXT, offered_at INTEGER NOT NULL)`,
          sql`CREATE INDEX pool_offers_pool ON pool_offers (pool, state)`,
          sql`CREATE TABLE pool_leases (id TEXT PRIMARY KEY, pool TEXT NOT NULL, resource TEXT, offer TEXT NOT NULL, holder TEXT NOT NULL,
            issued_at INTEGER NOT NULL, expires_at INTEGER NOT NULL, limits TEXT NOT NULL, used_units INTEGER NOT NULL, used_calls INTEGER NOT NULL,
            state TEXT NOT NULL, signature TEXT)`,
          sql`CREATE INDEX pool_leases_pool ON pool_leases (pool, state)`,
          sql`CREATE INDEX pool_leases_offer ON pool_leases (offer, state)`,
          sql`CREATE TABLE pool_receipts (id TEXT PRIMARY KEY, pool TEXT NOT NULL, lease TEXT NOT NULL, giver TEXT NOT NULL, taker TEXT NOT NULL,
            units INTEGER NOT NULL, body TEXT NOT NULL, signature TEXT, verified INTEGER NOT NULL, at INTEGER NOT NULL)`,
          sql`CREATE INDEX pool_receipts_pool ON pool_receipts (pool, at)`,
          sql`CREATE TABLE pool_owner_usage (lease TEXT PRIMARY KEY, units INTEGER NOT NULL, calls INTEGER NOT NULL) WITHOUT ROWID`,
        ],
        { discard: true },
      ),
    ),
  },
]

const PoolRow = Schema.Struct({
  id: Schema.String,
  resource: Schema.NullOr(Schema.String),
  name: Schema.String,
  coordinator: Schema.String,
  owner: Schema.String,
  agent: Schema.NullOr(Schema.String),
  policy: Schema.String,
  reciprocity: Schema.NullOr(Schema.fromJsonString(Reciprocity)),
  max_lease_ms: Schema.Number,
  created_at: Schema.Number,
})
const RemoteRow = Schema.Struct({ resource: Schema.String, pool: Schema.fromJsonString(Pool) })
const MemberRow = Schema.Struct({ pool: Schema.String, member: Schema.String, installation: Schema.NullOr(Schema.String), joined_at: Schema.Number })
const OfferRow = Schema.Struct({
  id: Schema.String,
  pool: Schema.String,
  owner: Schema.String,
  installation: Schema.String,
  capacity: Schema.fromJsonString(Capacity),
  concurrency: Schema.Number,
  price: Schema.Number,
  state: Schema.Literals(['open', 'withdrawn']),
  warning: Schema.NullOr(Schema.String),
  offered_at: Schema.Number,
  active: Schema.Number,
})
const LeaseState = Schema.Literals(['active', 'released', 'expired', 'exhausted'])
const LeaseRow = Schema.Struct({
  id: Schema.String,
  pool: Schema.String,
  resource: Schema.NullOr(Schema.String),
  offer: Schema.String,
  holder: Schema.String,
  issued_at: Schema.Number,
  expires_at: Schema.Number,
  limits: Schema.fromJsonString(LeaseLimits),
  used_units: Schema.Number,
  used_calls: Schema.Number,
  state: LeaseState,
  signature: Schema.NullOr(Schema.String),
})
const ReceiptRow = Schema.Struct({ body: Schema.fromJsonString(ReceiptBody), signature: Schema.NullOr(Schema.String), verified: Schema.Number })
const TotalRow = Schema.Struct({ member: Schema.String, units: Schema.Number })
const UsageRow = Schema.Struct({ units: Schema.Number, calls: Schema.Number })

const failed = (what: string) => (cause: unknown) =>
  new PoolsFailure({
    message: `pools could not ${what}: ${cause instanceof Error ? cause.message : String(cause)}`,
    hint: 'Check that the SQLite database under MAOCODE_HOME is writable and not locked by another process, then retry.',
  })

const decodeAll =
  <S extends Schema.Decoder<unknown>>(schema: S) =>
  (rows: ReadonlyArray<unknown>) =>
    Schema.decodeUnknownEffect(Schema.Array(schema))(rows)

const encodeJson = <S extends Schema.Codec<unknown, unknown>>(schema: S, value: S['Type']) => Schema.encodeSync(Schema.fromJsonString(schema))(value)

const toPool = (row: typeof PoolRow.Type): Pool => ({
  id: row.id,
  resource: row.resource,
  name: row.name,
  coordinator: row.coordinator,
  owner: row.owner,
  agent: row.agent,
  policy: row.policy,
  reciprocity: row.reciprocity,
  maxLeaseMs: row.max_lease_ms,
  createdAt: row.created_at,
})

const toOffer = (row: typeof OfferRow.Type): Offer => ({
  id: row.id,
  pool: row.pool,
  owner: row.owner,
  installation: row.installation,
  capacity: row.capacity,
  concurrency: row.concurrency,
  price: row.price,
  active: row.active,
  state: row.state,
  warning: row.warning,
  offeredAt: row.offered_at,
})

const toLease = (row: typeof LeaseRow.Type): Lease => ({
  id: row.id,
  pool: row.pool,
  resource: row.resource,
  offer: row.offer,
  holder: row.holder,
  issuedAt: row.issued_at,
  expiresAt: row.expires_at,
  limits: row.limits,
  used: { units: row.used_units, calls: row.used_calls },
  state: row.state,
  signature: row.signature,
})

/** The pools plugin's own tables; the ledger is a sum over receipts, never a separate balance that could drift. */
export const makeStore = Effect.gen(function* () {
  yield* migrate({ plugin: 'pools', migrations })
  const sql = yield* SqlClient.SqlClient

  const active = sql`(SELECT COUNT(*) FROM pool_leases l WHERE l.offer = o.id AND l.state = 'active') AS active`
  const toOffers = (rows: ReadonlyArray<unknown>) => Effect.map(decodeAll(OfferRow)(rows), decoded => decoded.map(toOffer))

  return {
    putPool: (pool: Pool) =>
      sql`INSERT INTO pools (id, resource, name, coordinator, owner, agent, policy, reciprocity, max_lease_ms, created_at)
        VALUES (${pool.id}, ${pool.resource}, ${pool.name}, ${pool.coordinator}, ${pool.owner}, ${pool.agent}, ${pool.policy},
        ${pool.reciprocity === null ? null : encodeJson(Reciprocity, pool.reciprocity)}, ${pool.maxLeaseMs}, ${pool.createdAt})`.pipe(
        Effect.asVoid,
        Effect.mapError(failed('store the pool')),
      ),
    pools: sql`SELECT * FROM pools ORDER BY id`.pipe(
      Effect.flatMap(decodeAll(PoolRow)),
      Effect.map(rows => rows.map(toPool)),
      Effect.mapError(failed('read pools')),
    ),
    /** By local id or resource id. */
    pool: (ref: string) =>
      sql`SELECT * FROM pools WHERE id = ${ref} OR resource = ${ref}`.pipe(
        Effect.flatMap(decodeAll(PoolRow)),
        Effect.map(rows => rows.map(toPool)[0]),
        Effect.mapError(failed('read the pool')),
      ),
    /** A pool coordinated elsewhere that a participant here joined, as its coordinator described it. */
    putRemote: (pool: Pool, at: number) =>
      sql`INSERT INTO pool_remotes (resource, pool, joined_at) VALUES (${pool.resource}, ${encodeJson(Pool, pool)}, ${at})
        ON CONFLICT (resource) DO UPDATE SET pool = excluded.pool`.pipe(Effect.asVoid, Effect.mapError(failed('remember the remote pool'))),
    removeRemote: (resource: string) =>
      sql`DELETE FROM pool_remotes WHERE resource = ${resource}`.pipe(Effect.asVoid, Effect.mapError(failed('forget the remote pool'))),
    remotes: sql`SELECT resource, pool FROM pool_remotes ORDER BY resource`.pipe(
      Effect.flatMap(decodeAll(RemoteRow)),
      Effect.map(rows => rows.map(row => row.pool)),
      Effect.mapError(failed('read remote pools')),
    ),
    putMember: (member: Member) =>
      sql`INSERT INTO pool_members (pool, member, installation, joined_at) VALUES (${member.pool}, ${member.member}, ${member.installation}, ${member.joinedAt})
        ON CONFLICT (pool, member) DO UPDATE SET left_at = NULL, installation = excluded.installation`.pipe(
        Effect.asVoid,
        Effect.mapError(failed('store the member')),
      ),
    leave: (pool: string, member: string, at: number) =>
      sql`UPDATE pool_members SET left_at = ${at} WHERE pool = ${pool} AND member = ${member}`.pipe(Effect.asVoid, Effect.mapError(failed('record leaving'))),
    members: (pool: string) =>
      sql`SELECT pool, member, installation, joined_at FROM pool_members WHERE pool = ${pool} AND left_at IS NULL ORDER BY joined_at, member`.pipe(
        Effect.flatMap(decodeAll(MemberRow)),
        Effect.map(rows => rows.map((row): Member => ({ pool: row.pool, member: row.member, installation: row.installation, joinedAt: row.joined_at }))),
        Effect.mapError(failed('read members')),
      ),
    putOffer: (offer: Offer) =>
      sql`INSERT INTO pool_offers (id, pool, owner, installation, capacity, concurrency, price, state, warning, offered_at)
        VALUES (${offer.id}, ${offer.pool}, ${offer.owner}, ${offer.installation}, ${encodeJson(Capacity, offer.capacity)}, ${offer.concurrency},
        ${offer.price}, ${offer.state}, ${offer.warning}, ${offer.offeredAt})`.pipe(Effect.asVoid, Effect.mapError(failed('store the offer'))),
    withdraw: (id: string) =>
      sql`UPDATE pool_offers SET state = 'withdrawn' WHERE id = ${id}`.pipe(Effect.asVoid, Effect.mapError(failed('withdraw the offer'))),
    offers: (pool: string) =>
      sql`SELECT o.*, ${active} FROM pool_offers o WHERE o.pool = ${pool} ORDER BY o.offered_at, o.id`.pipe(
        Effect.flatMap(toOffers),
        Effect.mapError(failed('read offers')),
      ),
    offer: (id: string) =>
      sql`SELECT o.*, ${active} FROM pool_offers o WHERE o.id = ${id}`.pipe(
        Effect.flatMap(toOffers),
        Effect.map(rows => rows[0]),
        Effect.mapError(failed('read the offer')),
      ),
    /** Insert, or replace the copy an owner keeps of a coordinator's lease. */
    putLease: (lease: Lease) =>
      sql`INSERT OR REPLACE INTO pool_leases (id, pool, resource, offer, holder, issued_at, expires_at, limits, used_units, used_calls, state, signature)
        VALUES (${lease.id}, ${lease.pool}, ${lease.resource}, ${lease.offer}, ${lease.holder}, ${lease.issuedAt}, ${lease.expiresAt},
        ${encodeJson(LeaseLimits, lease.limits)}, ${lease.used.units}, ${lease.used.calls}, ${lease.state}, ${lease.signature})`.pipe(
        Effect.asVoid,
        Effect.mapError(failed('store the lease')),
      ),
    lease: (id: string) =>
      sql`SELECT * FROM pool_leases WHERE id = ${id}`.pipe(
        Effect.flatMap(decodeAll(LeaseRow)),
        Effect.map(rows => rows.map(toLease)[0]),
        Effect.mapError(failed('read the lease')),
      ),
    leases: (pool: string) =>
      sql`SELECT * FROM pool_leases WHERE pool = ${pool} ORDER BY CASE state WHEN 'active' THEN 0 ELSE 1 END, issued_at DESC`.pipe(
        Effect.flatMap(decodeAll(LeaseRow)),
        Effect.map(rows => rows.map(toLease)),
        Effect.mapError(failed('read leases')),
      ),
    setLeaseState: (id: string, state: typeof LeaseState.Type) =>
      sql`UPDATE pool_leases SET state = ${state} WHERE id = ${id}`.pipe(Effect.asVoid, Effect.mapError(failed('update the lease'))),
    /** Expires every active lease past its end in one statement; returns nothing, readers see the new state. */
    expireDue: (now: number) =>
      sql`UPDATE pool_leases SET state = 'expired' WHERE state = 'active' AND expires_at <= ${now}`.pipe(
        Effect.asVoid,
        Effect.mapError(failed('expire leases')),
      ),
    addUse: (id: string, units: number) =>
      sql`UPDATE pool_leases SET used_units = used_units + ${units}, used_calls = used_calls + 1 WHERE id = ${id}`.pipe(
        Effect.asVoid,
        Effect.mapError(failed('count the use')),
      ),
    putReceipt: (receipt: Receipt) =>
      sql`INSERT INTO pool_receipts (id, pool, lease, giver, taker, units, body, signature, verified, at)
        VALUES (${receipt.id}, ${receipt.pool}, ${receipt.lease}, ${receipt.giver}, ${receipt.taker}, ${receipt.units},
        ${encodeJson(ReceiptBody, receipt)}, ${receipt.signature}, ${receipt.verified ? 1 : 0}, ${receipt.at}) ON CONFLICT (id) DO NOTHING`.pipe(
        Effect.asVoid,
        Effect.mapError(failed('store the receipt')),
      ),
    receipts: (options: { readonly pool: string; readonly lease?: string | undefined; readonly limit: number }) =>
      (options.lease === undefined
        ? sql`SELECT body, signature, verified FROM pool_receipts WHERE pool = ${options.pool} ORDER BY at DESC, id LIMIT ${options.limit}`
        : sql`SELECT body, signature, verified FROM pool_receipts WHERE pool = ${options.pool} AND lease = ${options.lease} ORDER BY at DESC, id LIMIT ${options.limit}`
      ).pipe(
        Effect.flatMap(decodeAll(ReceiptRow)),
        Effect.map(rows => rows.map((row): Receipt => ({ ...row.body, signature: row.signature, verified: row.verified === 1 }))),
        Effect.mapError(failed('read receipts')),
      ),
    /** Units given and taken per member, from verified receipts only; using your own offer counts as neither. */
    totals: (pool: string) =>
      Effect.all({
        given: sql`SELECT giver AS member, SUM(units) AS units FROM pool_receipts WHERE pool = ${pool} AND verified = 1 AND giver != taker GROUP BY giver`.pipe(
          Effect.flatMap(decodeAll(TotalRow)),
        ),
        taken: sql`SELECT taker AS member, SUM(units) AS units FROM pool_receipts WHERE pool = ${pool} AND verified = 1 AND giver != taker GROUP BY taker`.pipe(
          Effect.flatMap(decodeAll(TotalRow)),
        ),
      }).pipe(Effect.mapError(failed('read the ledger'))),
    /** The owner's own count of what it ran under a lease, independent of the coordinator's. */
    ownerUsage: (lease: string) =>
      sql`SELECT units, calls FROM pool_owner_usage WHERE lease = ${lease}`.pipe(
        Effect.flatMap(decodeAll(UsageRow)),
        Effect.map(rows => rows[0] ?? { units: 0, calls: 0 }),
        Effect.mapError(failed('read the owner usage')),
      ),
    addOwnerUsage: (lease: string, units: number) =>
      sql`INSERT INTO pool_owner_usage (lease, units, calls) VALUES (${lease}, ${units}, 1)
        ON CONFLICT (lease) DO UPDATE SET units = units + ${units}, calls = calls + 1`.pipe(Effect.asVoid, Effect.mapError(failed('count the owner usage'))),
  }
})

export type PoolsStore = Effect.Success<typeof makeStore>
