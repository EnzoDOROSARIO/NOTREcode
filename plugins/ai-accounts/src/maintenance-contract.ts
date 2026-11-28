import { defineOperation } from '@maocode/kernel'
import { Schema } from 'effect'
import { VersionProvider } from './version-contract.ts'
import { HarnessUpdateOutcome } from './harness-update-schema.ts'

/**
 * A target owner's permission for one other machine to ask this installation to update its CLIs. It names the recipient
 * principal, the machine it is valid on, when it expires and what it covers; revoking it stops queued work. A pair, an
 * enrollment token or a signed peer request is never a grant on its own.
 */
export const MaintenanceGrant = Schema.Struct({
  grantId: Schema.String,
  /** The installation the grant is valid on: a grant copied to another machine names the wrong one and is not valid. */
  machineId: Schema.String,
  /** The principal that may ask, as the calling installation's signed identity names it. */
  recipient: Schema.String,
  issuedAt: Schema.Number,
  expiresAt: Schema.Number,
  /** When the owner revoked it. A revoked grant never becomes valid again. */
  revokedAt: Schema.NullOr(Schema.Number),
  /** The CLIs it covers; `null` covers every provider this installation reports. */
  providers: Schema.NullOr(Schema.Array(VersionProvider)),
  note: Schema.String,
})
export type MaintenanceGrant = typeof MaintenanceGrant.Type

/** How a request stands against the grants this installation holds. `foreign` is a grant for another machine. */
export const GrantVerdict = Schema.Literals(['valid', 'missing', 'expired', 'revoked', 'foreign', 'uncovered'])
export type GrantVerdict = typeof GrantVerdict.Type

/** How one machine's update ended. `unknown-outcome` means the connection dropped mid-run: reconcile its receipt first. */
const FleetMachineState = Schema.Literals(['updated', 'already-current', 'refused', 'unreachable', 'failed', 'unsupported', 'unknown-outcome'])
type FleetMachineState = typeof FleetMachineState.Type

/**
 * What one machine did for one batch, kept after the process that asked is gone: the state, the peer's own plan and
 * outcome rows. A reconnect reads it instead of replaying an update that may already have run.
 */
export const MaintenanceReceipt = Schema.Struct({
  receiptId: Schema.String,
  batchId: Schema.String,
  planId: Schema.String,
  peerId: Schema.String,
  machineId: Schema.String,
  state: FleetMachineState,
  startedAt: Schema.Number,
  finishedAt: Schema.Number,
  outcomes: Schema.Array(HarnessUpdateOutcome),
})
export type MaintenanceReceipt = typeof MaintenanceReceipt.Type

/** The caller is not this installation's owner: a local process, or an owner session, may grant and revoke. */
export class MaintenanceNotOwner extends Schema.TaggedError<MaintenanceNotOwner>()('MaintenanceNotOwner', {
  message: Schema.String,
  hint: Schema.String,
}) {}

/** The consent store could not be read or written; nothing was granted, revoked or dispatched. */
export class MaintenanceStoreFailure extends Schema.TaggedError<MaintenanceStoreFailure>()('MaintenanceStoreFailure', {
  message: Schema.String,
  hint: Schema.String,
}) {}

/** A remote request no grant covers: expired, revoked, for another machine, or never issued. Nothing was updated. */
export class MaintenanceRefused extends Schema.TaggedError<MaintenanceRefused>()('MaintenanceRefused', {
  machineId: Schema.String,
  recipient: Schema.String,
  verdict: GrantVerdict,
  message: Schema.String,
  hint: Schema.String,
}) {}

/** The two ways a consent write fails: a caller that is not the owner, or a store that could not answer. */
const MaintenanceConsentError = Schema.Union([MaintenanceNotOwner, MaintenanceRefused, MaintenanceStoreFailure])

const Providers = Schema.Array(VersionProvider)

const Confirm = Schema.Literal(true).annotate({
  description: "The person asked for this, having been shown what it changes. A model never supplies it on a person's behalf.",
})

export const harnessGrants = defineOperation({
  id: 'harness.grants',
  kind: 'query',
  description:
    "This installation's maintenance consent, read as plain rows: the machine id a grant is valid on, and every grant another machine's owner issued here, revoked ones included. A peer reads it to see whether its request is covered; nothing is updated by reading.",
  input: Schema.Struct({}),
  output: Schema.Struct({ machineId: Schema.String, grants: Schema.Array(MaintenanceGrant) }),
  error: MaintenanceConsentError,
})

export const harnessGrant = defineOperation({
  id: 'harness.grant',
  kind: 'mutation',
  description:
    'Owner only: let one other machine ask this installation to preview and update its harness CLIs. The grant names the recipient principal, expires on its own, may cover only some CLIs, and is revocable at any time (harness.grantRevoke). Runs only when the user asked: it needs confirm:true.',
  input: Schema.Struct({
    recipient: Schema.String.annotate({
      description: 'The principal the other machine authenticates as, for example `installation:did:key:…` or `agent:<id>`.',
    }),
    providers: Schema.optionalKey(Providers).annotate({ description: 'Only these CLIs. Default: every CLI this installation reports.' }),
    ttlMs: Schema.optionalKey(Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 30 * 24 * 60 * 60 * 1000 }))).annotate({
      description: 'How long the grant lasts. Default: 12 hours, at most 30 days — a permission that never expires is not one to hand out.',
    }),
    note: Schema.optionalKey(Schema.String).annotate({ description: 'Why it was granted, shown in `mao harness grants`.' }),
    confirm: Confirm,
  }),
  output: MaintenanceGrant,
  error: MaintenanceConsentError,
})

export const harnessGrantRevoke = defineOperation({
  id: 'harness.grantRevoke',
  kind: 'mutation',
  description:
    'Owner only: revoke a maintenance grant at once, so a queued or in-flight remote update is refused from its next check. Runs only when the user asked: it needs confirm:true.',
  input: Schema.Struct({
    grantId: Schema.String.annotate({ description: 'The grant `mao harness grants` prints.' }),
    confirm: Confirm,
  }),
  output: MaintenanceGrant,
  error: MaintenanceConsentError,
})

export const harnessReceipts = defineOperation({
  id: 'harness.receipts',
  kind: 'query',
  description:
    'What each machine did for each fleet update batch, newest first: the peer, the state, the versions it moved and the batch it belongs to. A durable record read after a restart or a dropped connection, so an unknown outcome is reconciled instead of replayed.',
  input: Schema.Struct({
    limit: Schema.optionalKey(Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 100 }))).annotate({ description: 'How many receipts. Default: 20.' }),
  }),
  output: Schema.Array(MaintenanceReceipt),
  error: MaintenanceConsentError,
})

export const maintenanceOperations = [harnessGrants, harnessGrant, harnessGrantRevoke, harnessReceipts] as const
