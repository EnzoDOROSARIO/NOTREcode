import { type FederationError, Invitation, capabilitiesGrant, capabilitiesRevoke } from '@maocode/federation/contracts'
import type { InvokeError, KernelShape } from '@maocode/kernel'
import { Effect, Schema } from 'effect'
import { TeamFailure, type TeamVisibilityLevel } from './contracts.ts'
import type { TeamGrantRow } from './store.ts'
import { Visibility } from './visibility.ts'

/**
 * Grants are reconciled, never hand-issued: the wanted set is every team-visible thread times every roster member except
 * this installation, and the reconciliation issues what is missing, renews what is close to expiry and revokes what is no
 * longer wanted. A downgrade or a removal revokes first, so the wider capability never outlives the decision.
 */

/** How close to expiry a grant is renewed, so a teammate never loses access in the middle of a session. */
const renewalWindowMs = 7 * 24 * 60 * 60 * 1_000

const encodeInvitation = Schema.encodeSync(Schema.fromJsonString(Invitation))

/** One grant that should exist now: a teammate participant, one of this installation's threads, and the level it carries. */
export interface WantedGrant {
  /** The owner-keyed thread resource id. */
  readonly thread: string
  /** The teammate participant did the capability is signed for. */
  readonly grantee: string
  readonly level: TeamVisibilityLevel
}

/** What one reconciliation changed, for the operation that ran it. */
export interface GrantReport {
  readonly granted: number
  readonly renewed: number
  readonly revoked: number
}

/** The rows the reconciliation reads and writes; `makeTeamStore` answers it. */
export interface GrantStore {
  readonly grants: () => Effect.Effect<ReadonlyArray<TeamGrantRow>, TeamFailure>
  readonly putGrant: (row: TeamGrantRow) => Effect.Effect<void, TeamFailure>
  readonly dropGrant: (options: { readonly team: string; readonly thread: string; readonly grantee: string }) => Effect.Effect<void, TeamFailure>
}

const failure = (reason: TeamFailure['reason'], message: string, hint: string) => new TeamFailure({ reason, message, hint })

/** A failed grant or revocation, mapped at the call so its own meaning and recovery path stay. */
const asGrantFailure =
  (operation: string) =>
  (error: FederationError | InvokeError): TeamFailure => {
    switch (error._tag) {
      case 'UnknownResource':
        return failure('forbidden', `${operation} failed: ${error.reason}`, error.hint)
      case 'HostUnreachable':
        return failure('unreachable', `${operation} failed: ${error.reason}`, error.hint)
      case 'InvalidRecord':
        return failure('invalid', `${operation} failed: ${error.reason}`, error.hint)
      case 'FederationStorageFailure':
        return failure('storage', `${operation} failed: ${error.message}`, error.hint)
      case 'OperationDenied':
        return failure('forbidden', `${operation} was refused: ${error.reason}`, error.hint ?? 'Ask the installation that owns the team to allow it.')
      case 'ApprovalRequired':
        return failure('forbidden', `${operation} waits for an approval: ${error.reason}`, error.hint ?? 'Approve it, then retry.')
      case 'InvalidInput':
        return failure('invalid', `${operation}: ${error.message}`, error.hint ?? 'Check the team and the thread, then retry.')
      case 'ResolutionError':
        return failure(
          'unreachable',
          `${operation} needs the federation plugin on this installation: ${error.message}`,
          error.hint ?? 'Enable federation (plugins.builtin.federation.enabled), then retry.',
        )
      case 'PlanDrift':
        return failure(
          'invalid',
          `${operation} is pinned to a plan this kernel no longer has (${error.expected} → ${error.actual})`,
          'Re-run without a pinned plan, then retry.',
        )
    }
  }

const operationsOf = (level: TeamVisibilityLevel): readonly [string, ...string[]] | undefined => {
  const [first, ...rest] = Visibility.operations(level)
  return first === undefined ? undefined : [first, ...rest]
}

/**
 * Brings the grants of one team in line with what its visibility wants now. Revocations run first: a lowered level or a
 * removed member loses its wider capability before the narrower one is issued. A failed revocation fails the whole
 * reconciliation and keeps its row, so the next `team.feed` retries it instead of pretending the access is gone.
 */
export const reconcile = (options: {
  readonly team: string
  readonly kernel: KernelShape
  readonly store: GrantStore
  readonly now: number
  readonly ttlMs: number
  readonly wanted: ReadonlyArray<WantedGrant>
}): Effect.Effect<GrantReport, TeamFailure> =>
  Effect.gen(function* () {
    const key = (grant: { readonly thread: string; readonly grantee: string }) => `${grant.thread}\u0000${grant.grantee}`
    const wanted = new Map(options.wanted.filter(grant => Visibility.visible(grant.level)).map(grant => [key(grant), grant]))
    const existing = (yield* options.store.grants()).filter(row => row.team === options.team)
    const kept = new Set<string>()
    let revoked = 0
    // A row stays when its level still matches and it is not inside the renewal window; everything else is revoked, then
    // dropped, so the wanted pass below reissues it when it is still wanted.
    // Revoking one by one is the point: the first failure stops the run so the caller sees it, and the rows already
    // revoked stay revoked.
    // oxlint-disable-next-line effect-antislop/no-sequential-effect-yield-in-loop
    for (const row of existing) {
      const want = wanted.get(key(row))
      if (want !== undefined && want.level === row.level && row.expiresAt - options.now > renewalWindowMs) {
        kept.add(key(row))
        continue
      }
      yield* options.kernel
        .invoke(capabilitiesRevoke, { resource: row.thread, capabilityId: row.capabilityId })
        .pipe(Effect.mapError(asGrantFailure('capabilities.revoke')))
      yield* options.store.dropGrant({ team: row.team, thread: row.thread, grantee: row.grantee })
      revoked += 1
    }
    let granted = 0
    let renewed = 0
    const had = new Set(existing.map(row => key(row)))
    for (const want of options.wanted) {
      if (kept.has(key(want))) continue
      const operations = operationsOf(want.level)
      if (operations === undefined) continue
      const invitation: typeof Invitation.Type = yield* options.kernel
        .invoke(capabilitiesGrant, { resource: want.thread, grantee: want.grantee, operations: [...operations], ttlMs: options.ttlMs })
        .pipe(Effect.mapError(asGrantFailure('capabilities.grant')))
      yield* options.store.putGrant({
        team: options.team,
        thread: want.thread,
        grantee: want.grantee,
        level: want.level,
        capabilityId: invitation.capability.capability.id,
        expiresAt: invitation.capability.capability.expiresAt,
        invitation: encodeInvitation(invitation),
      })
      if (had.has(key(want))) renewed += 1
      else granted += 1
    }
    return { granted, renewed, revoked }
  })
