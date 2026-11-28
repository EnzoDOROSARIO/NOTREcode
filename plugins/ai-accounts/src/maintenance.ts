import { CallerGrant, CallerOwner, CallerSession, CurrentInvocation } from '@maocode/kernel'
import { Clock, Effect, Option } from 'effect'
import { fnv1a } from './fingerprint.ts'
import {
  type GrantVerdict,
  MaintenanceGrant,
  MaintenanceNotOwner,
  type MaintenanceReceipt,
  MaintenanceRefused,
  type MaintenanceStoreFailure,
} from './maintenance-contract.ts'
import { GrantPolicy, type MaintenanceStore } from './maintenance-store.ts'
import type { Provider } from './version-inventory.ts'

const defaultGrantTtlMs = 12 * 60 * 60 * 1000
const defaultReceiptLimit = 20

/**
 * The one sentence that fixes a refusal: the grant command for a missing or foreign row, then what each other verdict
 * means. A lookup, so the message and the hint cannot drift apart.
 */
const grantHints = (input: { readonly verdict: GrantVerdict; readonly recipient: string }) => {
  const hints = {
    missing: `Its owner grants it here: \`mao harness grant --recipient ${input.recipient} --yes\` on this machine, then retry.`,
    foreign: `Its owner grants it here: \`mao harness grant --recipient ${input.recipient} --yes\` on this machine, then retry.`,
    valid: 'Nothing to fix: the grant is valid.',
    revoked: 'The owner revoked that grant: ask for a new one, or run the update on that machine yourself.',
    expired: 'That grant expired: its owner issues a new one, then retry.',
    uncovered: 'That grant covers other CLIs: ask for one that covers these, or update them on that machine yourself.',
  } satisfies Record<GrantVerdict, string>
  return hints[input.verdict]
}

/**
 * Maintenance consent: who may ask this installation to update its CLIs, kept with the receipts of what came back. It
 * never runs an installer itself: a machine's own `harness.update` does, after its own grant check.
 */
export const makeMaintenance = (deps: { readonly store: MaintenanceStore; readonly machineId: string; readonly planTtlMs: number }) => {
  const now = Clock.currentTimeMillis

  /**
   * The owner is the person at this machine: a session the server authenticated as the owner, or an in-process caller no
   * transport vouched for (a CLI run, a notification action the person clicked). Anything a transport authenticated —
   * a paired device's token, a peer's signed request — has a session or a grant, and only a grant speaks for it here.
   */
  const isOwner = Effect.fnUntraced(function* () {
    if (yield* CallerOwner) return true
    const session = yield* CallerSession
    if (session !== undefined) return false
    return (yield* CallerGrant) === undefined
  })

  /** Whether the caller may act on this machine: the owner, or a caller a valid grant covers. */
  const requireGrant = Effect.fn('maintenance grant check')(function* (input: {
    readonly providers?: ReadonlyArray<Provider> | undefined
  }): Effect.fn.Return<void, MaintenanceRefused | MaintenanceStoreFailure> {
    if (yield* isOwner()) return
    const invocation = yield* CurrentInvocation
    const grants = yield* deps.store.listGrants()
    const verdict = GrantPolicy.verdict({
      grants,
      recipient: invocation.participant.id,
      machineId: deps.machineId,
      providers: input.providers,
      now: yield* now,
    })
    if (verdict === 'valid') return
    return yield* new MaintenanceRefused({
      machineId: deps.machineId,
      recipient: invocation.participant.id,
      verdict,
      message: `no grant on this machine covers ${invocation.participant.id} (${verdict}), so nothing was updated.`,
      hint: grantHints({ verdict, recipient: invocation.participant.id }),
    })
  })

  /** Owner only: a consent write. A non-owner caller is refused before anything is stored. */
  const requireOwner = Effect.fn('maintenance owner check')(function* (): Effect.fn.Return<void, MaintenanceNotOwner> {
    if (yield* isOwner()) return
    const invocation = yield* CurrentInvocation
    return yield* new MaintenanceNotOwner({
      message: `${invocation.participant.id} is not this installation's owner, so it cannot change maintenance consent.`,
      hint: 'Change grants and enrollments from this machine: `mao harness grants` shows the consent that stands.',
    })
  })

  const grants = Effect.fn('maintenance consent')(function* (): Effect.fn.Return<
    { readonly machineId: string; readonly grants: ReadonlyArray<MaintenanceGrant> },
    MaintenanceStoreFailure
  > {
    return { machineId: deps.machineId, grants: yield* deps.store.listGrants() }
  })

  const issueGrant = Effect.fn('maintenance grant')(function* (input: {
    readonly recipient: string
    readonly providers?: ReadonlyArray<Provider> | undefined
    readonly ttlMs?: number | undefined
    readonly note?: string | undefined
  }): Effect.fn.Return<MaintenanceGrant, MaintenanceStoreFailure> {
    const issuedAt = yield* now
    const grant: MaintenanceGrant = {
      grantId: `grant-${fnv1a(`${deps.machineId}|${input.recipient}|${issuedAt}`)}`,
      machineId: deps.machineId,
      recipient: input.recipient,
      issuedAt,
      expiresAt: issuedAt + (input.ttlMs ?? defaultGrantTtlMs),
      revokedAt: null,
      providers: input.providers === undefined ? null : [...input.providers],
      note: input.note ?? '',
    }
    yield* deps.store.putGrant(grant)
    return grant
  })

  const revokeGrant = Effect.fn('maintenance revoke grant')(function* (grantId: string) {
    const found = yield* deps.store.revokeGrant(grantId)
    if (Option.isSome(found)) return found.value
    return yield* new MaintenanceRefused({
      machineId: deps.machineId,
      recipient: '',
      verdict: 'missing',
      message: `no grant ${grantId} exists here, so nothing was revoked.`,
      hint: '`mao harness grants --json` lists the grants this machine holds.',
    })
  })

  const receiptsOf = Effect.fn('maintenance receipts read')(function* (
    limit: number | undefined,
  ): Effect.fn.Return<ReadonlyArray<MaintenanceReceipt>, MaintenanceStoreFailure> {
    return yield* deps.store.listReceipts(limit ?? defaultReceiptLimit)
  })

  return { requireOwner, requireGrant, grants, issueGrant, revokeGrant, receiptsOf }
}
