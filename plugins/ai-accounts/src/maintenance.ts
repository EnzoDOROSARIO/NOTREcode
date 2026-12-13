import { CallerGrant, CallerOwner, CallerSession, CurrentInvocation } from '@notrecode/kernel/invocation'
import { Clock, Context, Effect, Option, Schema } from 'effect'
import { fnv1a } from './fingerprint.ts'
import { HarnessUpdateOutcome, HarnessUpdateTarget } from './harness-update-schema.ts'
import {
  FleetMachine,
  type FleetMachineState,
  type FleetOutcome,
  type FleetPlan,
  FleetPlanStale,
  type FleetReport,
  type GrantVerdict,
  MaintenanceGrant,
  MaintenanceNotOwner,
  MaintenancePeer,
  type MaintenanceReceipt,
  MaintenanceRefused,
  type MaintenanceStoreFailure,
} from './maintenance-contract.ts'
import { GrantPolicy, type MaintenanceStore } from './maintenance-store.ts'
import type { Provider } from './version-inventory.ts'
import { TextKit } from '@notrecode/runtime-contracts/text'

/** The operations a fleet plan calls on another machine. Each one runs there, under that machine's own grant check. */
export type MaintenancePeerOperation = 'harness.grants' | 'harness.updatePlan' | 'harness.update'

/**
 * A channel to another machine, or why there is none. `unreachable` means nothing was sent; `lost` means the request went
 * out and the answer did not arrive, which is an unknown outcome to reconcile — never a reason to replay an installer.
 * `refused` means the machine answered and declined: its own words are the row.
 */
export class MaintenanceChannelFailure extends Schema.TaggedError<MaintenanceChannelFailure>()('MaintenanceChannelFailure', {
  peerId: Schema.String,
  kind: Schema.Literals(['unreachable', 'lost', 'refused']),
  message: Schema.String,
  hint: Schema.String,
}) {}

export interface MaintenancePeersShape {
  /**
   * Answers one operation on one enrolled machine, as an authenticated transport would: the peer sees the calling
   * principal its channel authenticated, never a value this input names. The transport channel (`maintenance-channel.ts`)
   * reaches a peer's `notre serve` over its address; without a channel, a plan reports every machine unreachable instead of
   * falling back to a shell.
   */
  readonly invoke: (request: {
    readonly peer: MaintenancePeer
    readonly operation: MaintenancePeerOperation
    readonly input: unknown
  }) => Effect.Effect<unknown, MaintenanceChannelFailure>
}

/** The channel to enrolled machines. Absent, a fleet plan lists every machine unreachable and nothing is dispatched. */
export class MaintenancePeers extends Context.Service<MaintenancePeers, MaintenancePeersShape>()('notrecode/ai-accounts/MaintenancePeers') {}

const defaultGrantTtlMs = 12 * 60 * 60 * 1000
const defaultReceiptLimit = 20

const GrantsAnswer = Schema.Struct({ machineId: Schema.String, grants: Schema.Array(MaintenanceGrant) })
const PeerPlanAnswer = Schema.Struct({
  planId: Schema.String,
  summary: Schema.Struct({ ready: Schema.Number, current: Schema.Number, manual: Schema.Number, missing: Schema.Number }),
  targets: Schema.Array(HarnessUpdateTarget),
})
const PeerReportAnswer = Schema.Struct({ planId: Schema.String, outcomes: Schema.Array(HarnessUpdateOutcome) })

const emptySummary = { ready: 0, current: 0, manual: 0, missing: 0 }

/**
 * The one sentence that fixes a refusal: the grant command for a missing or foreign row, then what each other verdict
 * means. A lookup, so the message and the hint cannot drift apart.
 */
const grantHints = (input: { readonly verdict: GrantVerdict; readonly recipient: string }) => {
  const hints = {
    missing: `Its owner grants it here: \`notre harness grant --recipient ${input.recipient} --yes\` on this machine, then retry.`,
    foreign: `Its owner grants it here: \`notre harness grant --recipient ${input.recipient} --yes\` on this machine, then retry.`,
    valid: 'Nothing to fix: the grant is valid.',
    revoked: 'The owner revoked that grant: ask for a new one, or run the update on that machine yourself.',
    expired: 'That grant expired: its owner issues a new one, then retry.',
    uncovered: 'That grant covers other CLIs: ask for one that covers these, or update them on that machine yourself.',
  } satisfies Record<GrantVerdict, string>
  return hints[input.verdict]
}

/** A plan request with only the fields the person chose: an explicit undefined would cross the wire as null. */
interface PlanRequest {
  readonly providers?: ReadonlyArray<Provider> | undefined
  readonly targetVersion?: string | undefined
  readonly refresh?: boolean | undefined
}
const planPayload = (input: {
  readonly providers: ReadonlyArray<Provider> | null
  readonly targetVersion: string | null
  readonly refresh: boolean | null
}): PlanRequest => ({
  ...(input.providers === null ? undefined : { providers: [...input.providers] }),
  ...(input.targetVersion === null ? undefined : { targetVersion: input.targetVersion }),
  ...(input.refresh === null ? undefined : { refresh: input.refresh }),
})

/**
 * Consent, receipts and the fleet coordinator for harness updates. It never runs an installer itself: a machine's own
 * `harness.update` does, after its own grant check, and this side keeps a durable receipt of what came back.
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
      message: `no grant on this machine covers ${invocation.participant.id}${verdict === 'missing' ? '' : ` (${verdict})`}: it can neither read nor update the CLIs here.`,
      hint: grantHints({ verdict, recipient: invocation.participant.id }),
    })
  })

  /** Owner only: a consent write. A non-owner caller is refused before anything is stored. */
  const requireOwner = Effect.fn('maintenance owner check')(function* (): Effect.fn.Return<void, MaintenanceNotOwner> {
    if (yield* isOwner()) return
    const invocation = yield* CurrentInvocation
    return yield* new MaintenanceNotOwner({
      message: `${invocation.participant.id} is not this installation's owner, so it cannot change maintenance consent.`,
      hint: 'Change grants and enrollments from this machine: `notre harness grants` and `notre harness peers` show the consent that stands.',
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
      hint: '`notre harness grants --json` lists the grants this machine holds.',
    })
  })

  const enrollPeer = Effect.fn('maintenance enroll')(function* (input: {
    readonly peerId: string
    readonly kind: MaintenancePeer['kind']
    readonly principal: string
    readonly machineId: string
    readonly url?: string | undefined
    readonly tokenRef?: string | undefined
    readonly note?: string | undefined
  }) {
    if ((input.url === undefined) !== (input.tokenRef === undefined))
      return yield* new MaintenanceRefused({
        machineId: deps.machineId,
        recipient: input.principal,
        verdict: 'missing',
        message: `enrolling ${input.peerId} needs both the address it answers on and the token reference, and only one was given, so nothing was recorded.`,
        hint: `Pass both: \`notre harness peer-enroll --peer-id ${input.peerId} --kind ${input.kind} --principal ${input.principal} --machine-id ${input.machineId} --url ws://HOST:PORT --token-ref secret:ALIAS --yes\`.`,
      })
    const peer: MaintenancePeer = {
      peerId: input.peerId,
      kind: input.kind,
      principal: input.principal,
      machineId: input.machineId,
      endpoint: input.url === undefined || input.tokenRef === undefined ? null : { url: input.url, tokenRef: input.tokenRef },
      addedAt: yield* now,
      note: input.note ?? '',
    }
    yield* deps.store.putPeer(peer)

    return peer
  })

  const dispatch = Effect.fn('maintenance dispatch')(function* (input: {
    readonly peer: MaintenancePeer
    readonly operation: MaintenancePeerOperation
    readonly payload: unknown
  }) {
    const channel = yield* Effect.serviceOption(MaintenancePeers)
    if (Option.isNone(channel))
      return yield* new MaintenanceChannelFailure({
        peerId: input.peer.peerId,
        kind: 'unreachable' as const,
        message: `no channel reaches ${input.peer.peerId}: this installation has no authenticated transport to it.`,
        hint: 'Enroll it through pairing or start the fleet worker, then plan again: an unreachable machine is never updated through a shell fallback.',
      })
    return yield* channel.value.invoke({ peer: input.peer, operation: input.operation, input: input.payload })
  })

  const rowOf = (peer: MaintenancePeer, fields: Omit<FleetMachine, 'peerId' | 'kind' | 'principal' | 'machineId'>): FleetMachine => ({
    peerId: peer.peerId,
    kind: peer.kind,
    principal: peer.principal,
    machineId: peer.machineId,
    ...fields,
  })

  /** One machine's row: reachable, granted, and its own preview. Read-only: nothing is installed anywhere. */
  const machineRow = Effect.fn('maintenance machine row')(function* (input: {
    readonly peer: MaintenancePeer
    readonly providers?: ReadonlyArray<Provider> | undefined
    readonly targetVersion?: string | undefined
    readonly refresh?: boolean | undefined
  }): Effect.fn.Return<FleetMachine> {
    const peer = input.peer
    const unreachable = (message: string, hint: string) =>
      rowOf(peer, { reachable: false, grant: 'missing', state: 'unreachable', planId: null, targets: [], summary: emptySummary, hint: `${message} ${hint}` })
    const answered = yield* Effect.result(dispatch({ peer, operation: 'harness.grants', payload: {} }))
    // A machine that answered and declined is not offline: its own words are the row, and its state is unsupported.
    if (answered._tag === 'Failure' && answered.failure.kind === 'refused')
      return rowOf(peer, {
        reachable: true,
        grant: 'missing',
        state: 'unsupported',
        planId: null,
        targets: [],
        summary: emptySummary,
        hint: `${answered.failure.message} ${answered.failure.hint}`,
      })
    if (answered._tag === 'Failure') return unreachable(answered.failure.message, answered.failure.hint)
    const grantsAnswer = yield* Effect.option(Schema.decodeUnknownEffect(GrantsAnswer)(answered.success))
    if (Option.isNone(grantsAnswer))
      return unreachable(
        `${peer.peerId} answered something this version cannot read.`,
        `Update NOTREcode on ${peer.peerId} and enroll it again: \`notre harness peers --json\` shows what is enrolled here.`,
      )
    // A machine that answers as another id is not the machine enrolled: a copied enrollment never reaches its machine.
    if (grantsAnswer.value.machineId !== peer.machineId)
      return rowOf(peer, {
        reachable: true,
        grant: 'foreign',
        state: 'unsupported',
        planId: null,
        targets: [],
        summary: emptySummary,
        hint: `${peer.peerId} answers as ${grantsAnswer.value.machineId}, not as the ${peer.machineId} enrolled here: enroll it again (\`notre harness peer-enroll\`).`,
      })
    const verdict = GrantPolicy.verdict({
      grants: grantsAnswer.value.grants,
      recipient: peer.principal,
      machineId: peer.machineId,
      providers: input.providers,
      now: yield* now,
    })
    if (verdict !== 'valid')
      return rowOf(peer, {
        reachable: true,
        grant: verdict,
        state: 'no-grant',
        planId: null,
        targets: [],
        summary: emptySummary,
        hint: `Its owner has not granted this installation (${verdict}): run \`notre harness grant --recipient ${peer.principal} --yes\` on ${peer.peerId}, then plan again.`,
      })
    // Only the fields the person actually chose: an explicit `undefined` would cross the wire as null and the target
    // would refuse its own input schema.
    const planned = yield* Effect.result(
      dispatch({
        peer,
        operation: 'harness.updatePlan',
        payload: planPayload({ providers: input.providers ?? null, targetVersion: input.targetVersion ?? null, refresh: input.refresh ?? null }),
      }),
    )
    if (planned._tag === 'Failure') return unreachable(planned.failure.message, planned.failure.hint)
    const plan = yield* Effect.option(Schema.decodeUnknownEffect(PeerPlanAnswer)(planned.success))

    if (Option.isNone(plan))
      return unreachable(
        `${peer.peerId} answered no readable plan.`,
        `Update NOTREcode on ${peer.peerId}, then plan again: a machine whose answer cannot be read is not updated.`,
      )
    const summary = plan.value.summary
    const ready = summary.ready > 0
    return rowOf(peer, {
      reachable: true,
      grant: verdict,
      state: ready ? 'ready' : 'nothing-to-do',
      planId: plan.value.planId,
      targets: plan.value.targets,
      summary,
      hint: ready
        ? `${TextKit.plural({ count: summary.ready, one: 'CLI' })} on ${peer.peerId} can be updated by its own installer.`
        : `${peer.peerId} has nothing to update: ${summary.current} up to date, ${summary.manual} manual, ${summary.missing} not installed.`,
    })
  })

  const fleetPlan = Effect.fn('maintenance fleet plan')(function* (input: {
    readonly providers?: ReadonlyArray<Provider> | undefined
    readonly targetVersion?: string | undefined
    readonly refresh?: boolean | undefined
  }): Effect.fn.Return<FleetPlan, MaintenanceStoreFailure> {
    const peers = yield* deps.store.listPeers()
    // One at a time: a plan is a read, and a fleet is not asked in parallel by a preview.
    const machines = yield* Effect.forEach(peers, peer => machineRow({ peer, ...input }), { concurrency: 1 })
    const createdAt = yield* now
    const plan: FleetPlan = {
      planId: fnv1a(`${machines.map(machine => `${machine.peerId}:${machine.machineId}:${machine.planId ?? ''}:${machine.grant}`).join('|')}|${createdAt}`),
      createdAt,
      expiresAt: createdAt + deps.planTtlMs,
      providers: input.providers === undefined ? null : [...input.providers],
      targetVersion: input.targetVersion ?? null,
      machines,
      summary: { machines: machines.length, ready: machines.filter(machine => machine.state === 'ready').length },
    }
    yield* deps.store.keepFleetPlan(plan)

    return plan
  })

  /** How a channel failure reads as a machine's state: a lost answer is an unknown outcome, a refusal is not offline. */
  const stateOfFailure = (kind: MaintenanceChannelFailure['kind']): FleetMachineState =>
    kind === 'lost' ? 'unknown-outcome' : kind === 'refused' ? 'unsupported' : 'unreachable'

  const stateOf = (outcomes: ReadonlyArray<HarnessUpdateOutcome>): FleetMachineState => {
    if (outcomes.some(outcome => outcome.state === 'failed')) return 'failed'
    if (outcomes.some(outcome => outcome.state === 'updated')) return 'updated'
    if (outcomes.length > 0 && outcomes.every(outcome => outcome.state === 'already-current')) return 'already-current'
    return 'unsupported'
  }

  const receiptId = (batchId: string, peerId: string) => `receipt-${fnv1a(`${batchId}|${peerId}`)}`

  const keepReceipt = (receipt: MaintenanceReceipt) => deps.store.recordReceipt(receipt)

  /** One machine: re-check its grant, ask it for a fresh plan, then run that plan there, keeping what it answered. */
  const runMachine = Effect.fn('maintenance run machine')(function* (input: {
    readonly machine: FleetMachine
    readonly batchId: string
    readonly planId: string
    readonly providers: ReadonlyArray<Provider> | null
    readonly targetVersion: string | null
  }): Effect.fn.Return<FleetOutcome, MaintenanceStoreFailure> {
    const machine = input.machine
    const startedAt = yield* now
    const outcome = (fields: {
      readonly state: FleetMachineState
      readonly outcomes?: ReadonlyArray<HarnessUpdateOutcome> | undefined
      readonly message: string
      readonly hint: string
    }): FleetOutcome => ({
      peerId: machine.peerId,
      machineId: machine.machineId,
      state: fields.state,
      outcomes: fields.outcomes === undefined ? [] : [...fields.outcomes],
      receiptId: receiptId(input.batchId, machine.peerId),
      message: fields.message,
      hint: fields.hint,
    })
    const remember = (finished: FleetOutcome) =>
      keepReceipt({
        receiptId: finished.receiptId,
        batchId: input.batchId,
        planId: input.planId,
        peerId: finished.peerId,
        machineId: finished.machineId,
        state: finished.state,
        startedAt,
        finishedAt: startedAt,
        outcomes: finished.outcomes,
      }).pipe(Effect.as(finished))
    if (machine.state === 'unreachable')
      return yield* remember(outcome({ state: 'unreachable', message: `nothing reached ${machine.peerId}.`, hint: machine.hint }))
    if (machine.state === 'unsupported')
      return yield* remember(outcome({ state: 'unsupported', message: `${machine.peerId} cannot be updated from here.`, hint: machine.hint }))
    if (machine.state === 'no-grant')
      return yield* remember(outcome({ state: 'refused', message: `${machine.peerId}'s owner has not granted this installation.`, hint: machine.hint }))
    if (machine.state === 'nothing-to-do')
      return yield* remember(outcome({ state: 'already-current', message: `${machine.peerId} has nothing to update.`, hint: machine.hint }))
    if (machine.planId === null) return yield* remember(outcome({ state: 'failed', message: `${machine.peerId} has no plan to run.`, hint: machine.hint }))
    // The machine as it is enrolled now, address included: a peer removed between the plan and the run is not asked.
    const peer = (yield* deps.store.listPeers()).find(enrolled => enrolled.peerId === machine.peerId)
    if (peer === undefined)
      return yield* remember(
        outcome({
          state: 'refused',
          message: `${machine.peerId} is no longer enrolled here, so it was not asked to update.`,
          hint: 'Plan again with the machines this installation still coordinates: `notre harness peers` lists them.',
        }),
      )
    // A revocation after the plan must stop queued work: the grant is read again right before the side effect, here.
    const grantsRecheck = yield* Effect.result(dispatch({ peer, operation: 'harness.grants', payload: {} }))
    if (grantsRecheck._tag === 'Failure')
      return yield* remember(
        outcome({
          state: stateOfFailure(grantsRecheck.failure.kind),
          message: `the grant of ${machine.peerId} could not be read again: ${grantsRecheck.failure.message}`,
          hint: 'Plan again once the machine answers: nothing was dispatched without re-reading its grant.',
        }),
      )
    const answered = yield* Effect.option(Schema.decodeUnknownEffect(GrantsAnswer)(grantsRecheck.success))
    const verdict = Option.isNone(answered)
      ? ('missing' as const)
      : GrantPolicy.verdict({
          grants: answered.value.grants,
          recipient: machine.principal,
          machineId: machine.machineId,
          providers: undefined,
          now: yield* now,
        })
    if (verdict !== 'valid')
      return yield* remember(
        outcome({
          state: 'refused',
          message: `${machine.peerId} no longer grants this installation (${verdict}), so it was not asked to update.`,
          hint: 'Plan again and ask that owner for a fresh grant: a revoked or expired grant stops queued work.',
        }),
      )
    // The plan the person approved was a preview: it expires and its rows drift, so the update runs on a plan this
    // machine prints now, over the same selection. A machine that is already current says so instead of installing twice.
    const fresh = yield* Effect.result(
      dispatch({
        peer,
        operation: 'harness.updatePlan',
        payload: planPayload({ providers: input.providers, targetVersion: input.targetVersion, refresh: null }),
      }),
    )
    if (fresh._tag === 'Failure')
      return yield* remember(
        outcome({
          state: stateOfFailure(fresh.failure.kind),
          message: `${machine.peerId} did not answer a fresh plan: ${fresh.failure.message}`,
          hint: 'Nothing was dispatched: a machine whose plan cannot be read is not updated.',
        }),
      )
    const current = yield* Effect.option(Schema.decodeUnknownEffect(PeerPlanAnswer)(fresh.success))
    if (Option.isNone(current))
      return yield* remember(
        outcome({
          state: 'unknown-outcome',
          message: `${machine.peerId} answered something this version cannot read as a plan.`,
          hint: 'Update NOTREcode on that machine, then plan again.',
        }),
      )
    if (current.value.summary.ready === 0)
      return yield* remember(
        outcome({
          state: 'already-current',
          message: `${machine.peerId} has nothing to update: ${current.value.summary.current} up to date, ${current.value.summary.manual} manual.`,
          hint: machine.hint,
        }),
      )
    const run = yield* Effect.result(dispatch({ peer, operation: 'harness.update', payload: { planId: current.value.planId, confirm: true } }))
    if (run._tag === 'Failure')
      return yield* remember(
        outcome({
          state: stateOfFailure(run.failure.kind),
          message: `the update of ${machine.peerId} did not answer: ${run.failure.message}`,
          hint:
            run.failure.kind === 'lost'
              ? 'Check `notre harness receipts`: the machine may have finished it. A lost answer is reconciled there, never replayed blind.'
              : 'Nothing was dispatched: plan again once the machine answers.',
        }),
      )
    const report = yield* Effect.option(Schema.decodeUnknownEffect(PeerReportAnswer)(run.success))
    if (Option.isNone(report))
      return yield* remember(
        outcome({
          state: 'unknown-outcome',
          message: `${machine.peerId} answered something this version cannot read after its update.`,
          hint: '`notre harness receipts` keeps the dispatch; check the versions on that machine with `notre harness versions` there.',
        }),
      )
    const state = stateOf(report.value.outcomes)
    return yield* remember(
      outcome({
        state,
        outcomes: report.value.outcomes,
        message:
          state === 'updated'
            ? `${machine.peerId} updated ${report.value.outcomes.filter(each => each.state === 'updated').length} CLI(s).`
            : state === 'already-current'
              ? `${machine.peerId} already reported the target version.`
              : `${machine.peerId} reported ${report.value.outcomes.map(each => `${each.provider}: ${each.state}`).join(', ')}.`,
        hint: machine.hint,
      }),
    )
  })

  const fleetUpdate = Effect.fn('maintenance fleet update')(function* (input: {
    readonly planId: string
    readonly peers?: ReadonlyArray<string> | undefined
  }): Effect.fn.Return<FleetReport, FleetPlanStale | MaintenanceStoreFailure> {
    const stored = yield* deps.store.getFleetPlan(input.planId)
    if (Option.isNone(stored))
      return yield* new FleetPlanStale({
        planId: input.planId,
        message: 'No fleet plan with that id is pending: it expired, or this installation never printed it.',
        hint: 'Run `notre harness plan --fleet` again and approve the plan it prints: nothing was changed anywhere.',
      })
    const plan = stored.value
    if (plan.expiresAt <= (yield* now))
      return yield* new FleetPlanStale({
        planId: input.planId,
        message: 'The approved fleet plan expired; nothing was changed.',
        hint: 'Run `notre harness plan --fleet` again: a stale approval is not one to act on.',
      })
    const known = new Set(plan.machines.map(machine => machine.peerId))
    const unknown = (input.peers ?? []).filter(peerId => !known.has(peerId))
    if (unknown.length > 0)
      return yield* new FleetPlanStale({
        planId: input.planId,
        message: `The approved plan does not include ${unknown.join(', ')}; nothing was changed.`,
        hint: 'Plan again with those machines in it: an approval names the exact machines it allows.',
      })
    const machines = input.peers === undefined ? plan.machines : plan.machines.filter(machine => input.peers?.includes(machine.peerId) === true)
    const startedAt = yield* now
    const batchId = `batch-${fnv1a(`${plan.planId}|${startedAt}`)}`
    // Rolling, one machine at a time: a shared store or a person's session is not updated under itself by a fan-out.
    const outcomes = yield* Effect.forEach(
      machines,
      machine => runMachine({ machine, batchId, planId: plan.planId, providers: plan.providers, targetVersion: plan.targetVersion }),
      { concurrency: 1 },
    )

    return { planId: plan.planId, batchId, startedAt, finishedAt: yield* now, outcomes }
  })

  const receiptsOf = Effect.fn('maintenance receipts read')(function* (limit: number | undefined) {
    return yield* deps.store.listReceipts(limit ?? defaultReceiptLimit)
  })

  return {
    requireOwner,
    requireGrant,
    grants,
    issueGrant,
    revokeGrant,
    enrollPeer,
    fleetPlan,
    fleetUpdate,
    receiptsOf,
    removePeer: deps.store.removePeer,
    peers: deps.store.listPeers,
  }
}
