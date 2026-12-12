import { type Migration, migrate } from '@notrecode/storage'
import { Effect, Option, Schema } from 'effect'
import { SqlClient } from 'effect/sql'
import { AuditEntry, Grant, type GrantState, SharingFailure } from './contracts.ts'

/**
 * Three tables, created by the first sharing call rather than at boot: grants (secret × machine × scope and its state),
 * leases (one per run resolution, ended by a revoke) and the audit trail (one row per secret a machine asked for). No
 * column holds a value, its length or a hash.
 */
const migrations: ReadonlyArray<Migration> = [
  {
    id: '001-secret-sharing',
    run: Effect.flatMap(Effect.service(SqlClient.SqlClient), sql =>
      Effect.gen(function* () {
        yield* sql`CREATE TABLE secret_grants (
          id TEXT PRIMARY KEY,
          secret TEXT NOT NULL,
          machine TEXT NOT NULL,
          machine_label TEXT,
          scope TEXT NOT NULL,
          state TEXT NOT NULL,
          note TEXT,
          proposed_by TEXT NOT NULL,
          created_at INTEGER NOT NULL,
          approved_at INTEGER,
          approved_by TEXT,
          revoked_at INTEGER,
          last_used_at INTEGER
        )`
        yield* sql`CREATE INDEX secret_grants_match ON secret_grants (secret, machine, scope, state)`
        yield* sql`CREATE TABLE secret_leases (
          id TEXT PRIMARY KEY,
          machine TEXT NOT NULL,
          run TEXT NOT NULL,
          grants TEXT NOT NULL,
          issued_at INTEGER NOT NULL,
          ended_at INTEGER
        )`
        yield* sql`CREATE TABLE secret_audit (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          secret TEXT NOT NULL,
          machine TEXT NOT NULL,
          scope TEXT NOT NULL,
          run TEXT NOT NULL,
          lease TEXT,
          outcome TEXT NOT NULL,
          reason TEXT,
          at INTEGER NOT NULL
        )`
        yield* sql`CREATE INDEX secret_audit_at ON secret_audit (at DESC)`
      }),
    ),
  },
]

const GrantRow = Schema.Struct({
  id: Schema.String,
  secret: Schema.String,
  machine: Schema.String,
  machine_label: Schema.NullOr(Schema.String),
  scope: Schema.String,
  state: Schema.String,
  note: Schema.NullOr(Schema.String),
  proposed_by: Schema.String,
  created_at: Schema.Number,
  approved_at: Schema.NullOr(Schema.Number),
  approved_by: Schema.NullOr(Schema.String),
  revoked_at: Schema.NullOr(Schema.Number),
  last_used_at: Schema.NullOr(Schema.Number),
})

const decodeGrantRow = Schema.decodeUnknownEffect(GrantRow)
const decodeGrant = Schema.decodeUnknownEffect(Grant)
const decodeAudit = Schema.decodeUnknownEffect(AuditEntry)
const LeaseRow = Schema.decodeUnknownEffect(
  Schema.Struct({ id: Schema.String, machine: Schema.String, issued_at: Schema.Number, ended_at: Schema.NullOr(Schema.Number) }),
)

const storage = (what: string) =>
  new SharingFailure({
    reason: 'storage',
    message: `could not ${what} in the secret sharing tables`,
    hint: 'Check that the NOTREcode database is writable and migrated (`notre doctor`), then retry.',
  })

const grantOf = (found: typeof GrantRow.Type) =>
  decodeGrant({
    id: found.id,
    secret: found.secret,
    machine: found.machine,
    machineLabel: found.machine_label,
    scope: found.scope,
    state: found.state,
    note: found.note,
    proposedBy: found.proposed_by,
    createdAt: found.created_at,
    approvedAt: found.approved_at,
    approvedBy: found.approved_by,
    revokedAt: found.revoked_at,
    lastUsedAt: found.last_used_at,
  })

export const makeSharingStore = Effect.fn('secret sharing store open')(function* (sql: SqlClient.SqlClient) {
  const ready = yield* Effect.cached(
    migrate({ plugin: 'secret-sharing', migrations }).pipe(
      Effect.provideService(SqlClient.SqlClient, sql),
      Effect.mapError(() => storage('create the tables')),
    ),
  )
  const grants = (query: Effect.Effect<ReadonlyArray<unknown>, unknown>, what: string) =>
    ready.pipe(
      Effect.andThen(query),
      Effect.flatMap(rows => Effect.forEach(rows, row => Effect.flatMap(decodeGrantRow(row), grantOf))),
      Effect.mapError(() => storage(what)),
    )

  const listGrants = (filter: { readonly secret?: string | undefined; readonly machine?: string | undefined; readonly state?: GrantState | undefined }) =>
    grants(
      sql`SELECT * FROM secret_grants
        WHERE (${filter.secret ?? null} IS NULL OR secret = ${filter.secret ?? null})
          AND (${filter.machine ?? null} IS NULL OR machine = ${filter.machine ?? null})
          AND (${filter.state ?? null} IS NULL OR state = ${filter.state ?? null})
        ORDER BY created_at DESC, id DESC`,
      'read the grants',
    )

  const getGrant = (id: string) =>
    Effect.map(grants(sql`SELECT * FROM secret_grants WHERE id = ${id}`, 'read the grant'), rows => Option.fromNullishOr(rows[0]))

  /** The live (proposed or active) grant for this secret, machine and scope, if one exists. */
  const findOpen = (key: { readonly secret: string; readonly machine: string; readonly scope: string }) =>
    Effect.map(
      grants(
        sql`SELECT * FROM secret_grants WHERE secret = ${key.secret} AND machine = ${key.machine} AND scope = ${key.scope}
          AND state IN ('proposed', 'active') ORDER BY created_at DESC LIMIT 1`,
        'read the grant',
      ),
      rows => Option.fromNullishOr(rows[0]),
    )

  const insertGrant = (grant: Grant) =>
    ready.pipe(
      Effect.andThen(
        sql`INSERT INTO secret_grants (id, secret, machine, machine_label, scope, state, note, proposed_by, created_at, approved_at, approved_by, revoked_at, last_used_at)
          VALUES (${grant.id}, ${grant.secret}, ${grant.machine}, ${grant.machineLabel}, ${grant.scope}, ${grant.state}, ${grant.note}, ${grant.proposedBy},
            ${grant.createdAt}, ${grant.approvedAt}, ${grant.approvedBy}, ${grant.revokedAt}, ${grant.lastUsedAt})`,
      ),
      Effect.asVoid,
      Effect.mapError(() => storage('record the grant')),
    )

  const saveGrant = (grant: Grant) =>
    ready.pipe(
      Effect.andThen(
        sql`UPDATE secret_grants SET state = ${grant.state}, approved_at = ${grant.approvedAt}, approved_by = ${grant.approvedBy},
          revoked_at = ${grant.revokedAt}, last_used_at = ${grant.lastUsedAt} WHERE id = ${grant.id}`,
      ),
      Effect.asVoid,
      Effect.mapError(() => storage('update the grant')),
    )

  const insertLease = (lease: {
    readonly id: string
    readonly machine: string
    readonly run: string
    readonly grants: ReadonlyArray<string>
    readonly at: number
  }) =>
    ready.pipe(
      Effect.andThen(
        sql`INSERT INTO secret_leases (id, machine, run, grants, issued_at, ended_at)
          VALUES (${lease.id}, ${lease.machine}, ${lease.run}, ${` ${lease.grants.join(' ')} `}, ${lease.at}, NULL)`,
      ),
      Effect.asVoid,
      Effect.mapError(() => storage('record the lease')),
    )

  const getLease = (id: string) =>
    ready.pipe(
      Effect.andThen(sql`SELECT id, machine, issued_at, ended_at FROM secret_leases WHERE id = ${id}`),
      Effect.flatMap(rows => (rows[0] === undefined ? Effect.succeed(Option.none()) : Effect.map(LeaseRow(rows[0]), Option.some))),
      Effect.mapError(() => storage('read the lease')),
    )

  /** Ends every live lease that rests on this grant; answers how many it ended. */
  const endLeases = (options: { readonly grant: string; readonly at: number }) =>
    ready.pipe(
      Effect.andThen(sql`UPDATE secret_leases SET ended_at = ${options.at} WHERE ended_at IS NULL AND instr(grants, ${` ${options.grant} `}) > 0 RETURNING id`),
      Effect.map(rows => rows.length),
      Effect.mapError(() => storage('end the leases')),
    )

  const countLiveLeases = (grant: string) =>
    ready.pipe(
      Effect.andThen(sql`SELECT id FROM secret_leases WHERE ended_at IS NULL AND instr(grants, ${` ${grant} `}) > 0`),
      Effect.map(rows => rows.length),
      Effect.mapError(() => storage('read the leases')),
    )

  const appendAudit = (entry: Omit<AuditEntry, 'id'>) =>
    ready.pipe(
      Effect.andThen(
        sql`INSERT INTO secret_audit (secret, machine, scope, run, lease, outcome, reason, at)
          VALUES (${entry.secret}, ${entry.machine}, ${entry.scope}, ${entry.run}, ${entry.lease}, ${entry.outcome}, ${entry.reason}, ${entry.at})`,
      ),
      Effect.asVoid,
      Effect.mapError(() => storage('record the audit row')),
    )

  const listAudit = (filter: { readonly secret?: string | undefined; readonly machine?: string | undefined; readonly limit: number }) =>
    ready.pipe(
      Effect.andThen(
        sql`SELECT * FROM secret_audit
          WHERE (${filter.secret ?? null} IS NULL OR secret = ${filter.secret ?? null})
            AND (${filter.machine ?? null} IS NULL OR machine = ${filter.machine ?? null})
          ORDER BY at DESC, id DESC LIMIT ${filter.limit}`,
      ),
      Effect.flatMap(rows => Effect.forEach(rows, row => decodeAudit(row))),
      Effect.mapError(() => storage('read the audit trail')),
    )

  return { listGrants, getGrant, findOpen, insertGrant, saveGrant, insertLease, getLease, endLeases, countLiveLeases, appendAudit, listAudit }
})

export type SharingStore = Effect.Success<ReturnType<typeof makeSharingStore>>
