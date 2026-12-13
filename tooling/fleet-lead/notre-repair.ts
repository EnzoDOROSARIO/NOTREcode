#!/usr/bin/env node
/* oxlint-disable antislop/no-export-bag -- this module is the local plugin's one seam: the operation contract, its run kind, the record schema the operator writes and the defaults a test reads are all boundaries an owner composes, and a namespace class would only put a level between them and the config file. */
/**
 * One parked landing, opened for at most one owner-gated repair round.
 *
 * R23 (`repair-preview.ts`) proves a refused queue entry into the two-step plan a person may approve: one owner gate,
 * then exactly one agent round judged by the checks that refused the landing. That tool prints; deciding to run belongs
 * to `plans.start` and `plans.approve`. This module is the local, owner-approved plugin that opens that plan once —
 * never twice — for the exact parked entry the owner or the approved lane trigger names.
 *
 * `fleetOrders.repair` is asked with the exact integration entry id and the lane the plugin was configured for. The
 * owner-reviewed order is read from the installation's data directory, and the queue row, the check receipt and the
 * thread's current revision are read again through the installation's own operations: the caller's copy of any of them
 * proves nothing. R23's `proposalOf` then refuses anything that is not still the reviewed, refused landing — an
 * unreviewed source, a conflicted rebase, an infrastructure or timeout-only park, a missing receipt, or a workspace
 * that moved past the reviewed tip. Each of those is a hold, and a hold creates no plan.
 *
 * The plan is created behind a durable intent: `runs.start` with a `runId` derived from the original order key, so a
 * duplicate delivery, a second refusal of the same order or a restart finds the same run instead of a fresh one, and the
 * one `plans.start` sits in a journaled activity whose idempotency key is that order key. An ambiguous outcome — the
 * activity did not commit but a plan already exists for the thread — is a hold, never a second plan: at most one repair
 * round per original order exists. After it runs, the owner reviews the new exact diff and enqueues it explicitly.
 *
 * Nothing here approves its own gate, starts an agent outside the plan, enqueues, pushes or moves a bookmark; an agent,
 * a guest, another peer or a restricted transport caller is denied before anything is created.
 */
import { contribute } from '@notrecode/kernel/contribution'
import { OperationDenied } from '@notrecode/kernel/errors'
import { CallerGrant, CallerOwner, CurrentInvocation } from '@notrecode/kernel/invocation'
import { Kernel, type KernelShape } from '@notrecode/kernel/kernel-service'
import { defineOperation } from '@notrecode/kernel/operation'
import { definePlugin } from '@notrecode/kernel/plugin'
import { whenLoaded } from '@notrecode/kernel/when-loaded'
import { integrationsList, type IntegrationEntry } from '../../plugins/integration-queue/src/contracts.ts'
import { plansStart } from '../../plugins/plans/src/contracts.ts'
import { checksGet, type CheckRun } from '../../plugins/project-checks/src/contracts.ts'
import { activity, runKind } from '../../plugins/runs/src/authoring.ts'
import { runsGet, runsStart } from '../../plugins/runs/src/contracts.ts'
import { workspacesRevision } from '../../plugins/workspace-jj/src/contracts.ts'
import { Effect, FileSystem, Option, Schema } from 'effect'
import { proposalOf, type RepairProposal, RepairRefused, type RepairRequest, ReviewedHandback } from './repair-preview.ts'

/** The run kind this plugin owns: one durable intent per original order, and nothing a trigger can start directly. */
const repairKind = 'fleetOrders.repair'

/** An entry id is a file name here: one token, never a path, so a crafted id cannot read another order. */
const EntryId = Schema.String.check(Schema.isPattern(/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/u))

/** The lane an owner approved repairs on: the exact landing bookmark a reviewed order targeted. */
const LaneName = Schema.String.check(Schema.isPattern(/^[A-Za-z0-9][A-Za-z0-9._/-]{0,199}$/u))

/**
 * The owner-reviewed order, as the owner records it in the installation's data directory. `reviewed` is exactly R22's
 * hand-back; the lane is the exact branch that review allowed, so a record written for another lane never applies.
 */
export const RepairRecord = Schema.Struct({
  version: Schema.Literal(1),
  lane: LaneName,
  reviewed: ReviewedHandback,
  /** The plan's whole spend limit, reviewed with the order by the same person. */
  budgetMicros: Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 50_000_000 })),
})
export type RepairRecord = typeof RepairRecord.Type

/** Where one entry's owner-reviewed order is recorded: inside the installation's data directory. */
export const repairRecordFileOf = (input: { readonly dataDir: string; readonly entryId: string }) =>
  `${input.dataDir.replace(/\/+$/u, '')}/fleet-repair/${input.entryId}.json`

/** The one durable id an original order's repair is started under: stable across deliveries, refusals and restarts. */
export const repairRunIdOf = (orderKey: string) => `repair-${orderKey}`

/**
 * What opening the repair did: `started` when this call created the plan, `existing` when the order's one repair was
 * already opened, `hold` when nothing was created and the message says why. A hold is an answer, not a failure: it is
 * journaled in the repair run so the same event never opens a plan on a later delivery.
 */
export const RepairOutcome = Schema.Struct({
  state: Schema.Literals(['started', 'existing', 'hold']),
  entryId: Schema.String,
  orderKey: Schema.NullOr(Schema.String),
  receiptId: Schema.NullOr(Schema.String),
  planId: Schema.NullOr(Schema.String),
  /** The run id of the repair intent; null for a hold decided before the intent existed. */
  runId: Schema.NullOr(Schema.String),
  message: Schema.String,
  hint: Schema.String,
})
export type RepairOutcome = typeof RepairOutcome.Type

/** A repair that could not be opened for a reason outside the reviewed refusal: reported, never retried as a plan. */
class RepairFailed extends Schema.TaggedError<RepairFailed>()('RepairFailed', {
  message: Schema.String,
  hint: Schema.String,
}) {}

export const fleetOrdersRepair = defineOperation({
  id: 'fleetOrders.repair',
  kind: 'mutation',
  description:
    'Opens the one owner-gated repair for a parked native landing: re-reads the installation’s queue row, check receipt and workspace revision plus the owner-reviewed order at <dataDir>/fleet-repair/<entryId>.json, and starts R23’s approve-then-repair plan once under a stable run id keyed by the original order. Unreviewed sources, conflicts, infrastructure-only failures, a missing receipt and a workspace past the reviewed tip are holds that create no plan; a duplicate delivery, a new refusal of the same order or a restart finds the existing repair instead of a second one. The owner approves the gate, exactly one repair round runs, and the owner reviews the new diff and enqueues it. An agent, a guest or another peer is denied before anything is created. Runs only when the user asked.',
  input: Schema.Struct({
    entryId: EntryId.annotate({ description: 'The exact integration entry id `notre integrations list` prints.' }),
    lane: LaneName.annotate({ description: 'The configured lane this repair is approved on: the reviewed landing bookmark.' }),
  }),
  output: RepairOutcome,
  error: Schema.Union([OperationDenied, RepairFailed]),
})

export interface NotreRepairOptions {
  /** The installation owner's participant id: the one person this operation obeys. */
  readonly ownerId: string
  /** The one lane this plugin is configured for: any other lane is denied before anything is created. */
  readonly lane: string
  /** The installation data directory the owner records reviewed orders in (`<home>/data`). */
  readonly dataDir: string
  /** The exact trigger participant a lane approval runs as, when the owner wired one; nothing else is a trigger. */
  readonly triggerParticipant?: string | undefined
}

/** A reviewed refusal that cannot be opened, with the recovery a person reads. */
interface Hold {
  readonly _tag: 'Hold'
  readonly orderKey: string | null
  readonly receiptId: string | null
  readonly message: string
  readonly hint: string
}

const hold = (input: { readonly orderKey?: string | null; readonly receiptId?: string | null; readonly message: string; readonly hint: string }): Hold => ({
  _tag: 'Hold',
  orderKey: input.orderKey ?? null,
  receiptId: input.receiptId ?? null,
  message: input.message,
  hint: input.hint,
})

/** What reading one record found: the order, or the hold that says why this entry has none. */
type RecordRead = { readonly _tag: 'Record'; readonly record: RepairRecord } | Hold

const readRepairRecord = Effect.fn('fleet repair record read')(function* (fs: FileSystem.FileSystem, options: NotreRepairOptions, entryId: string) {
  return yield* Effect.gen(function* () {
    const file = repairRecordFileOf({ dataDir: options.dataDir, entryId })
    const read = yield* fs.readFileString(file).pipe(
      Effect.match({
        onSuccess: (text: string) => ({ _tag: 'Text' as const, text }),
        onFailure: (error: { readonly reason: { readonly _tag: string } }) => ({ _tag: 'Failed' as const, reason: error.reason._tag }),
      }),
    )
    if (read._tag === 'Failed')
      return hold({
        message: `No owner-reviewed repair order is recorded for the integration entry ${entryId}`,
        hint: `Write the reviewed order at ${file} (version 1, lane, reviewed hand-back, budgetMicros), then ask again: a repair is never opened from an unreviewed source.`,
      }) satisfies RecordRead
    const decoded = yield* Schema.decodeUnknownEffect(Schema.fromJsonString(RepairRecord))(read.text).pipe(
      Effect.map(record => ({ _tag: 'Record' as const, record }) satisfies RecordRead),
      Effect.orElseSucceed(
        () =>
          hold({
            message: `The repair order at ${file} is not one this plugin wrote`,
            hint: 'Record it as { version: 1, lane, reviewed, budgetMicros }: an order that does not decode is never taken over.',
          }) satisfies RecordRead,
      ),
    )

    return decoded
  })
})

/** The installation's own queue row for the reviewed thread, or the hold that says the entry is not parked any more. */
const entryOf = Effect.fn('fleet repair queue row')(function* (kernel: KernelShape, reviewed: ReviewedHandback, entryId: string) {
  return yield* Effect.gen(function* () {
    const listed = yield* kernel.invoke(integrationsList, { thread: reviewed.thread })

    const entry = listed.find((candidate: IntegrationEntry) => candidate.id === entryId)
    if (entry === undefined)
      return hold({
        orderKey: reviewed.key,
        message: `The integration entry ${entryId} is not in thread ${reviewed.thread} any more`,
        hint: 'Read `notre integrations list` for that thread and hand the repair only the entry that is still parked: a stale event never opens a plan.',
      }) satisfies FoundEntry
    return { _tag: 'Found' as const, value: entry } satisfies FoundEntry
  })
})

type FoundEntry = { readonly _tag: 'Found'; readonly value: IntegrationEntry } | Hold
type FoundReceipt = { readonly _tag: 'Found'; readonly value: CheckRun } | Hold

/** The refused receipt the entry was decided on, never one the caller passes: a repair aims at the gate's own run. */
const receiptOf = Effect.fn('fleet repair receipt')(function* (kernel: KernelShape, reviewed: ReviewedHandback, entry: IntegrationEntry) {
  return yield* Effect.gen(function* () {
    if (entry.checkRunId === null)
      return hold({
        orderKey: reviewed.key,
        message: `The integration entry ${entry.id} records no check receipt`,
        hint: 'Run the checks for that entry (`notre checks run`) and let the queue refuse it again: a repair with no receipt has no failures to fix.',
      }) satisfies Hold
    const receipt = yield* kernel.invoke(checksGet, { runId: entry.checkRunId, threadId: reviewed.thread }).pipe(Effect.option)

    if (Option.isNone(receipt))
      return hold({
        orderKey: reviewed.key,
        receiptId: entry.checkRunId,
        message: `The check receipt ${entry.checkRunId} the entry was decided on cannot be read`,
        hint: 'Read `notre checks runs` for the thread and re-run the gates: a receipt nobody can read cannot say what to repair.',
      }) satisfies FoundReceipt
    return { _tag: 'Found' as const, value: receipt.value } satisfies FoundReceipt
  })
})

/**
 * The reviewed refusal, proved against the installation's own current state and handed to R23's `proposalOf`. Every
 * branch that is not the reviewed, refused landing is a hold, and a hold creates no plan.
 */
const planOfState = Effect.fn('fleet repair reviewed state')(function* (
  record: RepairRecord,
  kernel: KernelShape,
  entryId: string,
  lane: string,
  configuredLane: string,
): Effect.fn.Return<Hold | { readonly _tag: 'Proposal'; readonly proposal: RepairProposal }, unknown> {
  return yield* Effect.gen(function* () {
    const reviewed = record.reviewed
    if (record.lane !== configuredLane || record.lane !== reviewed.landing)
      return hold({
        orderKey: reviewed.key,
        message: `The repair order for ${entryId} was reviewed for lane ${record.lane}, not the configured lane ${configuredLane}`,
        hint: `Record the order again for ${configuredLane}, or run a repair plugin configured for ${record.lane}: a lane nobody approved opens no plan.`,
      }) satisfies Hold
    if (lane !== configuredLane)
      return hold({
        orderKey: reviewed.key,
        message: `The repair was asked on lane ${lane}, not the configured lane ${configuredLane}`,
        hint: `Pass lane ${configuredLane}: this plugin only opens repairs on the lane its owner approved.`,
      }) satisfies Hold
    const foundEntry = yield* entryOf(kernel, reviewed, entryId)
    if (foundEntry._tag === 'Hold') return foundEntry
    const foundReceipt = yield* receiptOf(kernel, reviewed, foundEntry.value)
    if (foundReceipt._tag === 'Hold') return foundReceipt
    const revision = yield* kernel.invoke(workspacesRevision, { thread: reviewed.thread }).pipe(Effect.option)
    if (Option.isNone(revision))
      return hold({
        orderKey: reviewed.key,
        receiptId: foundReceipt.value.id,
        message: `The workspace of thread ${reviewed.thread} has no readable revision`,
        hint: 'Open the thread workspace (`notre workspaces show`), repair it, then hand the repair again: a review it cannot compare against is never applied.',
      }) satisfies Hold
    const request: RepairRequest = {
      version: 1,
      reviewed,
      entry: foundEntry.value,
      receipt: foundReceipt.value,
      revision: revision.value,
      budgetMicros: record.budgetMicros,
    }
    const proposal = yield* proposalOf(request).pipe(Effect.result)
    if (proposal._tag === 'Failure') {
      const refusal = proposal.failure
      if (refusal instanceof RepairRefused)
        return hold({ orderKey: reviewed.key, receiptId: foundReceipt.value.id, message: refusal.message, hint: refusal.hint }) satisfies Hold
      return yield* Effect.fail(refusal)
    }

    return { _tag: 'Proposal' as const, proposal: proposal.success }
  })
})

/** The one `plans.start` this order ever makes: its activity is committed under the order key, so a redrive replays it. */
const RepairPlanReceipt = Schema.Union([
  Schema.Struct({ _tag: Schema.Literal('Started'), planId: Schema.String }),
  Schema.Struct({ _tag: Schema.Literal('Ambiguous'), message: Schema.String }),
  Schema.Struct({ _tag: Schema.Literal('Refused'), message: Schema.String, hint: Schema.String }),
])

const RepairRunInput = Schema.Struct({ entryId: EntryId, lane: LaneName, record: RepairRecord })

const repairBody = Effect.fn('fleet repair run body')(function* (options: NotreRepairOptions, input: typeof RepairRunInput.Type) {
  return yield* Effect.gen(function* () {
    const kernel = yield* Kernel
    const state = yield* planOfState(input.record, kernel, input.entryId, input.lane, options.lane)
    if (state._tag === 'Hold')
      return {
        state: 'hold' as const,
        entryId: input.entryId,
        orderKey: state.orderKey,
        receiptId: state.receiptId,
        planId: null,
        runId: null,
        message: state.message,
        hint: state.hint,
      } satisfies RepairOutcome
    const started = yield* activity(
      'start-repair-plan',
      kernel.invoke(plansStart, { threadId: input.record.reviewed.thread, plan: state.proposal.plan }).pipe(
        Effect.result,
        Effect.map(result => {
          if (result._tag === 'Success') return { _tag: 'Started' as const, planId: result.success.id } satisfies typeof RepairPlanReceipt.Type
          if (result.failure.message.includes('already runs plan'))
            return { _tag: 'Ambiguous' as const, message: result.failure.message } satisfies typeof RepairPlanReceipt.Type
          return {
            _tag: 'Refused' as const,
            message: result.failure.message,
            hint: 'Read the plan R23 proposed and `notre plans show` for the thread, then record the reviewed order again: a plan that cannot start opens nothing.',
          } satisfies typeof RepairPlanReceipt.Type
        }),
      ),
      { output: RepairPlanReceipt, idempotencyKey: `repair-plan:${input.record.reviewed.key}` },
    )

    if (started._tag === 'Ambiguous')
      return {
        state: 'hold' as const,
        entryId: input.entryId,
        orderKey: input.record.reviewed.key,
        receiptId: state.proposal.receiptId,
        planId: null,
        runId: null,
        message: `${started.message}: a plan already runs in thread ${input.record.reviewed.thread}, so this repair is a hold rather than a second one`,
        hint: 'Read `notre plans show` for that thread: the plan exists, and starting a second one would fight it for the thread’s turns.',
      } satisfies RepairOutcome
    if (started._tag === 'Refused')
      return {
        state: 'hold' as const,
        entryId: input.entryId,
        orderKey: input.record.reviewed.key,
        receiptId: state.proposal.receiptId,
        planId: null,
        runId: null,
        message: started.message,
        hint: started.hint,
      } satisfies RepairOutcome
    return {
      state: 'started' as const,
      entryId: input.entryId,
      orderKey: input.record.reviewed.key,
      receiptId: state.proposal.receiptId,
      planId: started.planId,
      runId: null,
      message: `One repair round for order ${input.record.reviewed.key} is open at plan ${started.planId}; the owner approves its gate, and the landing stays the owner's to enqueue`,
      hint: 'Approve the plan’s gate (`notre plans approve`), then review the new diff and enqueue it yourself with `notre integrations enqueue`.',
    } satisfies RepairOutcome
  })
})

/** An agent, a guest, another peer or a restricted transport caller is refused before anything is created. */
const authorizationOf = Effect.fn('fleet repair authority')(function* (options: NotreRepairOptions) {
  return yield* Effect.gen(function* () {
    const invocation = yield* CurrentInvocation
    const grant = yield* CallerGrant
    const ownerSession = yield* CallerOwner
    const id = invocation.participant.id
    const denied = (reason: string, hint: string) => new OperationDenied({ operationId: fleetOrdersRepair.id, by: id, reason, hint })
    if (invocation.participant.kind === 'agent')
      return yield* Effect.fail(
        denied(
          'an agent never opens its own repair',
          'Ask the installation owner to open the repair, or let them hand the order back: an agent’s turn may not approve the round that judges it.',
        ),
      )
    if (grant !== undefined && !ownerSession)
      return yield* Effect.fail(
        denied(
          'only the installation owner, on their own session, opens a repair',
          'Run it from the owner’s session, or from the exact lane trigger the owner configured: another credential opens no plan.',
        ),
      )
    if (id !== options.ownerId && id !== 'local' && id !== options.triggerParticipant)
      return yield* Effect.fail(
        denied(
          `${id} is not the installation owner and not the approved repair trigger`,
          `Ask ${options.ownerId} to open the repair, or configure that id as the lane's trigger: nobody else spends the owner's round.`,
        ),
      )
  })
})

/** The outcome after this call found the order's repair already existed: the same receipt, never a second plan. */
const existingOutcome = (outcome: RepairOutcome, runId: string): RepairOutcome => ({ ...outcome, state: 'existing', runId })

/**
 * The local plugin: one operation, one run kind, and the wiring that makes them reachable from the CLI, MCP and other
 * plugins. Load it in the owner's runtime with the owner, the lane and the data directory this installation uses.
 */
export const notreRepairPlugin = (options: NotreRepairOptions) =>
  definePlugin({
    id: 'fleet-orders',
    version: '0.1.0',
    operations: [fleetOrdersRepair],
    setup: Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem

      return [
        contribute(fleetOrdersRepair).impl({
          name: 'owner-gated',
          run: input =>
            Effect.gen(function* () {
              const kernel: KernelShape = yield* Kernel
              yield* authorizationOf(options)
              const found = yield* readRepairRecord(fs, options, input.entryId)
              if (found._tag === 'Hold')
                return {
                  state: 'hold' as const,
                  entryId: input.entryId,
                  orderKey: null,
                  receiptId: null,
                  planId: null,
                  runId: null,
                  message: found.message,
                  hint: found.hint,
                } satisfies RepairOutcome
              const runId = repairRunIdOf(found.record.reviewed.key)
              // The durable intent: the same original order always names this one run, so a duplicate delivery, a new
              // refusal of the order or a restart lands on the repair that exists instead of opening another.
              const existing = yield* kernel.invoke(runsGet, { runId }).pipe(Effect.option)
              if (Option.isSome(existing) && existing.value.output !== null) {
                const outcome = yield* Schema.decodeUnknownEffect(RepairOutcome)(existing.value.output).pipe(Effect.option)
                if (Option.isSome(outcome)) return existingOutcome(outcome.value, runId)
                return yield* Effect.fail(
                  new RepairFailed({
                    message: `The repair run ${runId} exists but keeps no readable repair outcome`,
                    hint: `Read \`notre runs get ${runId}\`: an unreadable receipt never opens a second plan.`,
                  }),
                )
              }
              const started = yield* kernel
                .invoke(runsStart, {
                  kind: repairKind,
                  runId,
                  threadId: found.record.reviewed.thread,
                  input: { entryId: input.entryId, lane: input.lane, record: found.record },
                })
                .pipe(
                  Effect.mapError(
                    error =>
                      new RepairFailed({
                        message: error.message,
                        hint: 'Read `notre runs list` and `notre plans show` for the thread, then resume the repair instead of asking again: load the fleet-orders plugin so its run kind exists.',
                      }),
                  ),
                )
              const settled = yield* kernel.invoke(runsGet, { runId: started.runId }).pipe(
                Effect.mapError(
                  error =>
                    new RepairFailed({
                      message: `The repair run ${runId} could not be read after it started (${error.message})`,
                      hint: 'Read `notre runs list` for the intent, and resume it with `notre runs resume` instead of asking again: a repair is never opened twice.',
                    }),
                ),
              )
              if (settled.output === null)
                return {
                  state: 'hold' as const,
                  entryId: input.entryId,
                  orderKey: found.record.reviewed.key,
                  receiptId: null,
                  planId: null,
                  runId,
                  message: `The repair run ${runId} parked before it recorded an outcome`,
                  hint: `Read \`notre runs get ${runId}\` and resume it (\`notre runs resume ${runId}\`): the plan is never opened a second time.`,
                } satisfies RepairOutcome
              const outcome = yield* Schema.decodeUnknownEffect(RepairOutcome)(settled.output).pipe(
                Effect.mapError(
                  () =>
                    new RepairFailed({
                      message: `The repair run ${runId} keeps no readable repair outcome`,
                      hint: `Read \`notre runs get ${runId}\`: an unreadable receipt never opens a second plan.`,
                    }),
                ),
              )

              return { ...outcome, runId }
            }),
        }),
        ...[
          runKind({
            kind: repairKind,
            description: 'One owner-gated repair of a parked native landing: R23’s approve-then-repair plan, opened once per original order.',
            startOperation: fleetOrdersRepair.id,
            input: RepairRunInput,
            output: RepairOutcome,
            run: input => repairBody(options, input),
          }),
        ]
          .flat()
          .map(whenLoaded),
      ]
    }),
  })
