import type { Migration } from '@maocode/storage-sqlite'
import { Clock, Config, Effect, FileSystem, Option, Path, Schema } from 'effect'
import { SqlClient } from 'effect/sql'
import { VersionProvider } from './version-contract.ts'
import { type GrantVerdict, MaintenanceGrant, MaintenanceReceipt, MaintenanceStoreFailure } from './maintenance-contract.ts'

/**
 * The durable side of maintenance consent: who may ask this installation to update its CLIs, which machines this one may
 * ask, and what each batch actually did. It lives in the installation database, so an approval, a revocation and a
 * receipt survive the process that recorded them — the plan's rule that a restart is not a cancellation or a success.
 */
export const maintenanceMigrations: ReadonlyArray<Migration> = [
  {
    id: '003-ai-accounts-maintenance-consent',
    run: Effect.flatMap(Effect.service(SqlClient.SqlClient), sql =>
      Effect.asVoid(
        sql`CREATE TABLE ai_harness_grants (
          grant_id TEXT PRIMARY KEY,
          machine_id TEXT NOT NULL,
          recipient TEXT NOT NULL,
          issued_at INTEGER NOT NULL,
          expires_at INTEGER NOT NULL,
          revoked_at INTEGER,
          providers TEXT,
          note TEXT NOT NULL
        )`,
      ),
    ),
  },
  {
    id: '005-ai-accounts-maintenance-batches',
    run: Effect.flatMap(Effect.service(SqlClient.SqlClient), sql =>
      Effect.asVoid(
        sql`CREATE TABLE ai_harness_receipts (
          receipt_id TEXT PRIMARY KEY,
          batch_id TEXT NOT NULL,
          plan_id TEXT NOT NULL,
          peer_id TEXT NOT NULL,
          machine_id TEXT NOT NULL,
          state TEXT NOT NULL,
          started_at INTEGER NOT NULL,
          finished_at INTEGER NOT NULL,
          receipt TEXT NOT NULL
        )`,
      ),
    ),
  },
]

const storeFailure = (what: string) => () =>
  new MaintenanceStoreFailure({
    message: `could not ${what} in the maintenance tables`,
    hint: 'Check that the maocode database is writable and migrated (mao doctor), then retry: nothing was changed by this failure.',
  })

const GrantRow = Schema.Struct({
  grant_id: Schema.String,
  machine_id: Schema.String,
  recipient: Schema.String,
  issued_at: Schema.Number,
  expires_at: Schema.Number,
  revoked_at: Schema.NullOr(Schema.Number),
  providers: Schema.NullOr(Schema.String),
  note: Schema.String,
})

const ReceiptRow = Schema.Struct({ receipt: Schema.String })

const decodeProviders = Schema.decodeUnknownSync(Schema.fromJsonString(Schema.NullOr(Schema.Array(VersionProvider))))

/**
 * How a request stands against this installation's grants, from its own rows: `valid` needs an unrevoked, unexpired grant
 * for this recipient, issued for this machine, covering the CLIs asked about. One valid grant is enough; a revoked one is
 * never revived by another row.
 */
export class GrantPolicy {
  static readonly verdict = (input: {
    readonly grants: ReadonlyArray<MaintenanceGrant>
    readonly recipient: string
    readonly machineId: string
    readonly providers: ReadonlyArray<string> | undefined
    readonly now: number
  }): GrantVerdict => {
    const forRecipient = input.grants.filter(grant => grant.recipient === input.recipient)
    if (forRecipient.length === 0) return 'missing'
    const forMachine = forRecipient.filter(grant => grant.machineId === input.machineId)
    if (forMachine.length === 0) return 'foreign'
    const covers = (grant: MaintenanceGrant) =>
      input.providers === undefined || grant.providers === null || input.providers.every(provider => grant.providers?.includes(provider as never) === true)
    if (forMachine.some(grant => grant.revokedAt === null && grant.expiresAt > input.now && covers(grant))) return 'valid'
    if (forMachine.some(grant => grant.revokedAt !== null)) return 'revoked'
    if (forMachine.some(grant => grant.expiresAt <= input.now)) return 'expired'
    return 'uncovered'
  }
}

export const makeMaintenanceStore = (sql: SqlClient.SqlClient) => {
  const listGrants = Effect.fn('maintenance grants')(function* (): Effect.fn.Return<ReadonlyArray<MaintenanceGrant>, MaintenanceStoreFailure> {
    const rows =
      yield* sql`SELECT grant_id, machine_id, recipient, issued_at, expires_at, revoked_at, providers, note FROM ai_harness_grants ORDER BY issued_at DESC`.pipe(
        Effect.mapError(storeFailure('read the maintenance grants')),
      )
    return yield* Effect.forEach(rows, row => {
      const decoded = Schema.decodeUnknownEffect(GrantRow)(row)
      return decoded.pipe(
        Effect.map((each): MaintenanceGrant => ({
          grantId: each.grant_id,
          machineId: each.machine_id,
          recipient: each.recipient,
          issuedAt: each.issued_at,
          expiresAt: each.expires_at,
          revokedAt: each.revoked_at,
          providers: each.providers === null ? null : decodeProviders(each.providers),
          note: each.note,
        })),
        Effect.mapError(storeFailure('read a maintenance grant')),
      )
    })
  })

  const putGrant = (grant: MaintenanceGrant) =>
    sql`INSERT OR REPLACE INTO ai_harness_grants (grant_id, machine_id, recipient, issued_at, expires_at, revoked_at, providers, note)
      VALUES (${grant.grantId}, ${grant.machineId}, ${grant.recipient}, ${grant.issuedAt}, ${grant.expiresAt}, ${grant.revokedAt}, ${grant.providers === null ? null : JSON.stringify(grant.providers)}, ${grant.note})`.pipe(
      Effect.asVoid,
      Effect.mapError(storeFailure('write the maintenance grant')),
    )

  const revokeGrant = Effect.fn('maintenance revoke')(function* (grantId: string) {
    const now = yield* Clock.currentTimeMillis
    yield* sql`UPDATE ai_harness_grants SET revoked_at = ${now} WHERE grant_id = ${grantId} AND revoked_at IS NULL`.pipe(
      Effect.mapError(storeFailure('revoke the maintenance grant')),
    )
    const grants = yield* listGrants()
    return Option.fromUndefinedOr(grants.find(grant => grant.grantId === grantId))
  })

  const recordReceipt = (receipt: MaintenanceReceipt) =>
    Effect.gen(function* () {
      const now = yield* Clock.currentTimeMillis
      // Bounded: the newest hundred batches are what a person reconciles; older receipts are not worth the rows.
      yield* sql`DELETE FROM ai_harness_receipts WHERE finished_at <= ${now - 30 * 24 * 60 * 60 * 1000}`
      yield* sql`INSERT OR REPLACE INTO ai_harness_receipts (receipt_id, batch_id, plan_id, peer_id, machine_id, state, started_at, finished_at, receipt)
        VALUES (${receipt.receiptId}, ${receipt.batchId}, ${receipt.planId}, ${receipt.peerId}, ${receipt.machineId}, ${receipt.state}, ${receipt.startedAt}, ${receipt.finishedAt}, ${JSON.stringify(receipt)})`
    }).pipe(Effect.asVoid, Effect.mapError(storeFailure('keep the update receipt')))

  const listReceipts = Effect.fn('maintenance receipts')(function* (
    limit: number,
  ): Effect.fn.Return<ReadonlyArray<MaintenanceReceipt>, MaintenanceStoreFailure> {
    const rows = yield* sql`SELECT receipt FROM ai_harness_receipts ORDER BY finished_at DESC LIMIT ${limit}`.pipe(
      Effect.mapError(storeFailure('read the update receipts')),
    )
    return yield* Effect.forEach(rows, row =>
      Schema.decodeUnknownEffect(ReceiptRow)(row).pipe(
        Effect.flatMap(each => Schema.decodeUnknownEffect(Schema.fromJsonString(MaintenanceReceipt))(each.receipt)),
        Effect.mapError(storeFailure('read an update receipt')),
      ),
    )
  })

  return { listGrants, putGrant, revokeGrant, recordReceipt, listReceipts }
}

export type MaintenanceStore = ReturnType<typeof makeMaintenanceStore>

/**
 * The id this installation answers as: a durable random id in the maocode home, created on first use. A grant issued on
 * one machine names it, so a grant copied elsewhere, or one issued for a machine that no longer exists, never matches.
 */
export const localMachineId = (deps: { readonly fs: FileSystem.FileSystem; readonly path: Path.Path }) =>
  Effect.gen(function* () {
    const home = yield* Config.option(Config.String('MAOCODE_HOME'))
    const userHome = yield* Config.option(Config.String('HOME'))
    const root = Option.isSome(home) ? home.value : deps.path.join(Option.getOrElse(() => '.')(userHome), '.maocode')
    const file = deps.path.join(root, 'harness-maintenance', 'machine-id')
    const existing = yield* deps.fs.readFileString(file).pipe(Effect.orElseSucceed(() => ''))
    if (existing.trim().length > 0) return existing.trim()
    const created = `machine-${globalThis.crypto.randomUUID()}`
    yield* deps.fs.makeDirectory(deps.path.dirname(file), { recursive: true }).pipe(
      Effect.andThen(deps.fs.writeFileString(file, `${created}\n`)),
      Effect.catchCause(() => Effect.void),
    )
    return created
  })
