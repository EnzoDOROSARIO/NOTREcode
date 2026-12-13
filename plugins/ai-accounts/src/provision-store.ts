import type { Migration } from '@notrecode/storage'
import { Effect, Option, Schema } from 'effect'
import { SqlClient } from 'effect/sql'
import { ProvisionDestination, ProvisionFailure, ProvisionReceipt } from './provision-contracts.ts'

/**
 * The receipts table: one row per provisioning act, from the plan that proposed it to the state it reached. It holds no
 * credential, no envelope and no secret value — the account, the target, the destination alias, the state and who
 * approved it is all it knows, which is what makes `accounts.provision.list` safe to read.
 */

export const provisionMigrations: ReadonlyArray<Migration> = [
  {
    id: '002-ai-provision',
    run: Effect.flatMap(Effect.service(SqlClient.SqlClient), sql =>
      Effect.asVoid(
        Effect.all([
          sql`CREATE TABLE ai_provision_receipts (
            receipt TEXT PRIMARY KEY,
            account TEXT NOT NULL,
            provider TEXT NOT NULL,
            credential_kind TEXT NOT NULL,
            transfer TEXT NOT NULL,
            target_kind TEXT NOT NULL,
            target_id TEXT NOT NULL,
            target_label TEXT NOT NULL,
            destination TEXT NOT NULL,
            state TEXT NOT NULL,
            digest TEXT NOT NULL,
            note TEXT NOT NULL,
            created_at INTEGER NOT NULL,
            expires_at INTEGER NOT NULL,
            approved_at INTEGER,
            approved_by TEXT,
            sent_at INTEGER,
            received_at INTEGER,
            revoked_at INTEGER,
            revoked_reason TEXT
          )`,
          sql`CREATE INDEX ai_provision_receipts_created ON ai_provision_receipts (created_at DESC)`,
        ]),
      ),
    ),
  },
]

const Row = Schema.Struct({
  receipt: Schema.String,
  account: Schema.String,
  provider: Schema.String,
  credential_kind: Schema.String,
  transfer: Schema.String,
  target_kind: Schema.String,
  target_id: Schema.String,
  target_label: Schema.String,
  destination: Schema.String,
  state: Schema.String,
  /** The state this row has at the clock a `list` read was made with; absent from a `get`, which reads the row itself. */
  effective_state: Schema.optionalKey(Schema.String),
  digest: Schema.String,
  note: Schema.String,
  created_at: Schema.Number,
  expires_at: Schema.Number,
  approved_at: Schema.NullOr(Schema.Number),
  approved_by: Schema.NullOr(Schema.String),
  sent_at: Schema.NullOr(Schema.Number),
  received_at: Schema.NullOr(Schema.Number),
  revoked_at: Schema.NullOr(Schema.Number),
  revoked_reason: Schema.NullOr(Schema.String),
})
type Row = typeof Row.Type

const failure = (what: string) =>
  new ProvisionFailure({
    reason: 'storage',
    message: `could not ${what} in the provisioning receipts table`,
    hint: 'Check that the NOTREcode database is writable and migrated (`notre doctor`), then retry.',
  })

const decodeReceipt = Schema.decodeUnknownEffect(ProvisionReceipt)
const decodeDestination = Schema.decodeUnknownEffect(Schema.fromJsonString(ProvisionDestination))

const fromRow = (row: Row) =>
  Effect.gen(function* () {
    const destination = yield* decodeDestination(row.destination)
    const receipt = yield* decodeReceipt({
      receipt: row.receipt,
      account: row.account,
      provider: row.provider,
      credentialKind: row.credential_kind,
      transfer: row.transfer,
      target: { kind: row.target_kind, deviceId: row.target_id },
      targetLabel: row.target_label,
      destination,
      state: row.effective_state ?? row.state,
      digest: row.digest,
      note: row.note,
      createdAt: row.created_at,
      expiresAt: row.expires_at,
      approvedAt: row.approved_at,
      approvedBy: row.approved_by,
      sentAt: row.sent_at,
      receivedAt: row.received_at,
      revokedAt: row.revoked_at,
      revokedReason: row.revoked_reason,
    })

    return receipt
  })

const encodeDestination = Schema.encodeEffect(Schema.fromJsonString(ProvisionDestination))

/** The receipts table, over the `SqlClient` the entry point provides. */
export const makeProvisionStore = (sql: SqlClient.SqlClient) => {
  const rows = (query: Effect.Effect<ReadonlyArray<unknown>, unknown>) =>
    Effect.flatMap(query, found => Effect.forEach(found, row => Effect.flatMap(Schema.decodeUnknownEffect(Row)(row), fromRow)))

  const get = (id: string) =>
    rows(sql`SELECT * FROM ai_provision_receipts WHERE receipt = ${id}`).pipe(
      Effect.map(found => Option.fromNullishOr(found[0])),
      Effect.mapError(() => failure('read the receipt')),
    )

  /**
   * The receipts at the caller's clock. Only `fresh` writes `expired`, and a read never writes, so a receipt whose
   * lifetime ran out while it was `proposed`, `approved` or `sent` is reported as `expired` here: the filter, the
   * ordering and the limit all see that effective state, and the row keeps what it holds.
   */
  const list = (filter: { readonly state?: string | undefined; readonly limit: number; readonly now: number }) =>
    rows(
      sql`SELECT *, CASE WHEN state IN ('proposed', 'approved', 'sent') AND expires_at <= ${filter.now} THEN 'expired' ELSE state END AS effective_state
        FROM ai_provision_receipts
        WHERE (${filter.state ?? null} IS NULL
          OR (CASE WHEN state IN ('proposed', 'approved', 'sent') AND expires_at <= ${filter.now} THEN 'expired' ELSE state END) = ${filter.state ?? null})
        ORDER BY created_at DESC, receipt DESC LIMIT ${filter.limit}`,
    ).pipe(Effect.mapError(() => failure('read the receipts')))

  const insert = (receipt: ProvisionReceipt) =>
    Effect.flatMap(
      encodeDestination(receipt.destination),
      destination =>
        sql`INSERT INTO ai_provision_receipts (receipt, account, provider, credential_kind, transfer, target_kind, target_id, target_label,
        destination, state, digest, note, created_at, expires_at, approved_at, approved_by, sent_at, received_at, revoked_at, revoked_reason)
      VALUES (${receipt.receipt}, ${receipt.account}, ${receipt.provider}, ${receipt.credentialKind}, ${receipt.transfer}, ${receipt.target.kind},
        ${receipt.target.deviceId}, ${receipt.targetLabel}, ${destination}, ${receipt.state}, ${receipt.digest}, ${receipt.note}, ${receipt.createdAt},
        ${receipt.expiresAt}, ${receipt.approvedAt}, ${receipt.approvedBy}, ${receipt.sentAt}, ${receipt.receivedAt}, ${receipt.revokedAt},
        ${receipt.revokedReason})`,
    ).pipe(
      Effect.asVoid,
      Effect.mapError(() => failure('record the receipt')),
    )

  const save = (receipt: ProvisionReceipt) =>
    sql`UPDATE ai_provision_receipts SET state = ${receipt.state}, approved_at = ${receipt.approvedAt}, approved_by = ${receipt.approvedBy},
      sent_at = ${receipt.sentAt}, received_at = ${receipt.receivedAt}, revoked_at = ${receipt.revokedAt}, revoked_reason = ${receipt.revokedReason}
      WHERE receipt = ${receipt.receipt}`.pipe(
      Effect.asVoid,
      Effect.mapError(() => failure('update the receipt')),
    )

  return { get, list, insert, save }
}

export type ProvisionStore = ReturnType<typeof makeProvisionStore>
