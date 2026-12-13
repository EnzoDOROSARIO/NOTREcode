#!/usr/bin/env node
/* oxlint-disable antislop/no-export-bag -- this module is the local recovery plugin's one seam: the operation, its run kind and the options an owner composes in their pinned project are all boundaries, and a namespace class would only put a level between the owner's config and the plugin it names. */
/**
 * One failed native order attempt, backed off without replaying it.
 *
 * A terminal Vibe 5xx (502, 503, 504) proves the provider failed, not that the turn did nothing: the CLI may have run
 * effects before the gateway answered. Replaying `runs.retry` is therefore not resuming a session — it is guessing at
 * side effects. The legacy retry-provider.sh retried at 5, 10 and 20 minutes; this plugin keeps that cadence and changes
 * the actor: at each due instant it posts one owner notice, so a person reviews the attempt and decides.
 *
 * `fleetOrders.retryReview` consumes one allowlisted order's failed run id. It reads the run (`runs.get`), its record
 * (`runs.record`), the current workspace revision (`workspaces.revision`) and the backlog attempt that links the run's
 * thread, and only a terminal Vibe 502/503/504 receipt with a complete hand-back (the dispatch intent and a recorded
 * model step) opens the lineage. A transport ambiguity without a status, an HTML page or a Codex failure this build
 * cannot type is a human hold — never a guessed retry. The lineage is a durable run keyed by the failed run id, so a
 * duplicate delivery, a restart or a fourth refusal finds the same one.
 *
 * The durable run parks on a timer per due instant (`awaitTimer`), and at each instant re-reads the attempt, its
 * workspace revision, the native order and every run on that thread. A moved workspace, an order that left doing, a
 * revoked allowlist entry, a parked order or a newer active attempt cancels the lineage without a notice. Nothing here
 * starts an agent, resumes a session, replays a turn or calls `runs.retry`: the notice links the same thread's explicit
 * `agent.run` review and names the edits and effects to inspect.
 */
import { contribute } from '@notrecode/kernel/contribution'
import { OperationDenied } from '@notrecode/kernel/errors'
import { CallerGrant, CallerOwner, CurrentInvocation } from '@notrecode/kernel/invocation'
import { Kernel, type KernelShape } from '@notrecode/kernel/kernel-service'
import { defineOperation } from '@notrecode/kernel/operation'
import { definePlugin } from '@notrecode/kernel/plugin'
import { whenLoaded } from '@notrecode/kernel/when-loaded'
import { backlogList } from '../../plugins/backlog/src/contracts.ts'
import { notificationsSend } from '../../plugins/inbox/src/contracts.ts'
import { activity, awaitTimer, runKind } from '../../plugins/runs/src/authoring.ts'
import { runsGet, runsList, runsRecord, runsStart } from '../../plugins/runs/src/contracts.ts'
import { workspacesRevision } from '../../plugins/workspace-jj/src/contracts.ts'
import { Effect, Option, Schema } from 'effect'
import type { ParticipantRef } from '../../plugins/threads/src/contracts.ts'

/** The run kind this plugin owns: one durable backup per failed attempt, nothing a trigger can start directly. */
const providerRecoveryKind = 'fleetOrders.providerRecovery'

/** The cadence the legacy script retried at, unchanged: 5, 10 and 20 minutes after the failure. */
const recoveryDueMinutes: ReadonlyArray<number> = [5, 10, 20]

/** The statuses a terminal provider failure may carry: a 5xx that says the provider failed, never the turn's work. */
const recoverableStatuses: ReadonlyArray<number> = [502, 503, 504]

/** The normalized diagnostic agent-runtimes writes for a terminal Vibe 5xx: the exact text, status included. */
const gatewayReason = /Vibe provider temporarily unavailable \(HTTP (5\d\d)\)/u

/** One attempt that may be reminded: what the owner reviews before a person retries it themselves. */
export const ProviderRecoveryInput = Schema.Struct({
  /** The failed attempt, and the lineage's identity: one failed run is one backup, however often the event repeats. */
  failedRunId: Schema.String,
  /** The native order (backlog item) that attempt belongs to. */
  itemId: Schema.String,
  threadId: Schema.String,
  /** The account the failed receipt recorded, when the turn recorded one: a different account is a different attempt. */
  account: Schema.NullOr(Schema.String),
  /** The workspace revision the model step recorded: a moved workspace means the reminder no longer describes it. */
  revision: Schema.NullOr(Schema.String),
  /** The terminal status the provider answered with. */
  status: Schema.Int,
  dueMinutes: Schema.Array(Schema.Int),
})
export type ProviderRecoveryInput = typeof ProviderRecoveryInput.Type

/** What the lineage did: how many notices went out, or why it stopped before one did. */
const ProviderRecoveryOutcome = Schema.Struct({
  state: Schema.Literals(['completed', 'cancelled']),
  notices: Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)),
  reason: Schema.NullOr(Schema.String),
})
type ProviderRecoveryOutcome = typeof ProviderRecoveryOutcome.Type

/** The answer an owner reads: the lineage it opened, or the hold that created nothing. */
export const RetryReviewOutcome = Schema.Struct({
  state: Schema.Literals(['watching', 'existing', 'hold']),
  failedRunId: Schema.String,
  itemId: Schema.NullOr(Schema.String),
  recoveryRunId: Schema.NullOr(Schema.String),
  gatewayStatus: Schema.NullOr(Schema.Int),
  dueMinutes: Schema.Array(Schema.Int),
  message: Schema.String,
  hint: Schema.String,
})
export type RetryReviewOutcome = typeof RetryReviewOutcome.Type

export const fleetOrdersRetryReview = defineOperation({
  id: 'fleetOrders.retryReview',
  kind: 'mutation',
  description:
    'Opens the one owner backup for a native order attempt that failed on a terminal Vibe 502/503/504: reads the run, its record, the workspace revision and the backlog attempt again, then parks a durable lineage that posts one owner notice at 5, 10 and 20 minutes, re-checking the attempt, revision, order and newer runs at each due instant and cancelling on any change. The notice links the same thread’s explicit agent.run review and names what to inspect; nothing is retried, resumed or replayed. A transport ambiguity without a status, an HTML page or an untyped Codex failure is a hold. An agent, a peer, a worker or a restricted caller is denied, and an order outside the configured allowlist opens nothing. Runs only when the user asked.',
  input: Schema.Struct({ runId: Schema.String.annotate({ description: 'The failed attempt run id (`notre runs list` prints it).' }) }),
  output: RetryReviewOutcome,
  error: Schema.Union([OperationDenied]),
})

export interface ProviderRecoveryOptions {
  /** The installation owner's participant id: the one person this plugin notifies and obeys. */
  readonly ownerId: string
  /** The native order ids (backlog items) this owner allowed reminders for: anything else opens nothing. */
  readonly orders: ReadonlyArray<string>
  /** The cadence, in minutes; default 5, 10 and 20, the legacy script's. */
  readonly dueMinutes?: ReadonlyArray<number> | undefined
  /** The exact trigger participant an approved lane runs as; nothing else is a trigger. */
  readonly triggerParticipant?: string | undefined
}

/** The provider's terminal status when the run's reason is the normalized Vibe 5xx diagnostic, else null. */
const gatewayStatusOf = (reason: string | null): number | null => {
  if (reason === null) return null
  const match = gatewayReason.exec(reason)
  if (match === null) return null
  const status = Number.parseInt(match[1] ?? '', 10)
  return recoverableStatuses.includes(status) ? status : null
}

/** Why a reason this plugin will not remind about is a hold, or null when it is the terminal provider failure. */
const unsupportedReasonOf = (reason: string | null): { readonly message: string; readonly hint: string } | null => {
  if (reason === null)
    return {
      message: 'The attempt records no failure reason, so nothing here proves the provider failed',
      hint: 'Read `notre runs show <runId>` and decide yourself: a backup needs the terminal receipt, not a memory of it.',
    }
  if (gatewayStatusOf(reason) !== null) return null
  if (/HTML page, not a model response/u.test(reason))
    return {
      message: 'The provider answered with a page that has no status, so this failure cannot be classified',
      hint: 'A person decides: inspect the preserved session and the effects it may have run before retrying. A guessed retry is what this refusal exists to prevent.',
    }
  if (/codex/iu.test(reason))
    return {
      message: 'The attempt failed on Codex, whose failure is not typed to a terminal provider receipt here',
      hint: 'Codex resume stays an operator decision: read `notre runs show <runId>` and retry it yourself when you know what ran.',
    }
  return {
    message: 'The attempt did not fail on a terminal Vibe 502/503/504, so no provider backup applies',
    hint: 'Read the run’s own failure (`notre runs show <runId>`): an ordinary failure, an auth or quota refusal, or a lost dispatch has its own recovery.',
  }
}

/** The parts of a recorded step this plugin reads: values an older record may omit, decoded once, never asserted. */
const RecordedStep = Schema.Struct({
  account: Schema.optionalKey(Schema.String),
  workspace: Schema.optionalKey(Schema.Struct({ commitId: Schema.String })),
})
const decodeRecordedStep = Schema.decodeUnknownOption(RecordedStep)

/** What one record says about the attempt: its dispatch, the workspace it saw and the account it ran under. */
const attemptRecordOf = (record: {
  readonly recorded: boolean
  readonly entries: ReadonlyArray<{ readonly name: string; readonly data: typeof Schema.Json.Type }>
}) => {
  const entries = record.recorded ? record.entries : []
  const intent = entries.find(entry => entry.name === 'external-intent')
  const steps = entries.flatMap(entry => {
    const decoded = decodeRecordedStep(entry.data)
    return Option.isSome(decoded) ? [{ name: entry.name, ...decoded.value }] : []
  })
  const account = steps.find(step => step.name === 'quota-admission' && step.account !== undefined && step.account !== '')?.account ?? null
  const revision = steps.find(step => step.workspace !== undefined)?.workspace?.commitId ?? null
  return { complete: intent !== undefined && revision !== null, account, revision }
}

/** The backlog item whose `attempt` link is this thread, or none: the native order an attempt belongs to. */
const attemptOf = Effect.fn('fleet provider recovery attempt')(function* (
  kernel: KernelShape,
  threadId: string,
): Effect.fn.Return<Option.Option<{ readonly id: string; readonly status: string; readonly attention: boolean }>> {
  return yield* Effect.gen(function* () {
    const board = yield* kernel.invoke(backlogList, {}).pipe(Effect.option)

    if (Option.isNone(board)) return Option.none<{ readonly id: string; readonly status: string; readonly attention: boolean }>()
    const item = board.value.items.find(candidate => candidate.links.some(link => link.relation === 'attempt' && link.target === threadId))
    return item === undefined
      ? Option.none<{ readonly id: string; readonly status: string; readonly attention: boolean }>()
      : Option.some({ id: item.id, status: item.status, attention: item.attention !== 'none' })
  })
})

const ownerParticipant = (options: ProviderRecoveryOptions): ParticipantRef => ({ id: options.ownerId, kind: 'human', installation: null })

/** The state one due instant reads before it may post: the attempt, revision, order and every run on the thread. */
const stateAtDue = Effect.fn('fleet provider recovery due state')(function* (
  options: ProviderRecoveryOptions,
  kernel: KernelShape,
  input: ProviderRecoveryInput,
) {
  return yield* Effect.gen(function* () {
    const detail = yield* kernel.invoke(runsGet, { runId: input.failedRunId }).pipe(Effect.option)
    if (Option.isNone(detail)) return { cancelled: true, reason: 'the failed attempt no longer exists' }
    const run = detail.value
    if (run.state !== 'failed') return { cancelled: true, reason: `the attempt is ${run.state}, not failed` }
    if (gatewayStatusOf(run.reason) !== input.status)
      return { cancelled: true, reason: 'the attempt’s failure is no longer the same terminal provider receipt' }
    const record = yield* kernel.invoke(runsRecord, { runId: input.failedRunId }).pipe(Effect.option)
    if (Option.isNone(record)) return { cancelled: true, reason: 'the attempt’s record cannot be read any more' }
    const recorded = attemptRecordOf(record.value)
    if (!recorded.complete) return { cancelled: true, reason: 'the attempt’s hand-back is no longer complete' }
    if (input.account !== null && recorded.account !== input.account) return { cancelled: true, reason: 'the attempt recorded a different account' }
    const item = yield* attemptOf(kernel, input.threadId)
    if (Option.isNone(item)) return { cancelled: true, reason: 'the native order is gone' }
    if (!options.orders.includes(item.value.id)) return { cancelled: true, reason: 'the owner revoked the allowlist entry for this order' }
    if (item.value.status !== 'doing') return { cancelled: true, reason: `the order is ${item.value.status}, not doing: it was moved or published` }
    if (item.value.attention) return { cancelled: true, reason: 'a person already parked the order' }
    const revision = yield* kernel.invoke(workspacesRevision, { thread: input.threadId }).pipe(Effect.option)
    if (input.revision !== null && (Option.isNone(revision) || revision.value.commitId !== input.revision))
      return { cancelled: true, reason: 'the workspace moved since the reviewed attempt' }
    const runs = yield* kernel.invoke(runsList, { threadId: input.threadId }).pipe(Effect.option)

    if (Option.isSome(runs)) {
      const newer = runs.value.find(candidate => {
        const active = candidate.state === 'running' || candidate.state === 'waiting' || candidate.state === 'waitingApproval' || candidate.state === 'queued'
        return active && candidate.kind !== providerRecoveryKind && candidate.runId !== input.failedRunId && candidate.createdAt >= run.createdAt
      })
      if (newer !== undefined) return { cancelled: true, reason: `a newer attempt ${newer.runId} is ${newer.state}` }
    }
    const reason: string | null = null
    return { cancelled: false, reason }
  })
})

/** One notice: what a person reads, and the same-thread review that is the only retry this plugin allows. */
const noticeOf = (input: ProviderRecoveryInput, minutes: number) => ({
  title: `Vibe ${input.status} on attempt ${input.failedRunId}; review it before retrying (backup ${minutes} min)`,
  body: [
    `The provider answered HTTP ${input.status} ${minutes} minutes ago, and the turn may have run effects before it.`,
    `Inspect the attempt (\`notre runs show ${input.failedRunId}\`), the thread's workspace and its edits (\`git status\`), then retry it yourself with \`agent.run\` in thread ${input.threadId}: nothing was resumed or replayed here.`,
    'This backup stops after three notices, and stops on its own if the order moves, the workspace changes or a newer attempt starts.',
  ].join(' '),
  thread: input.threadId,
})

const recoveryBody = Effect.fn('fleet provider recovery body')(function* (options: ProviderRecoveryOptions, input: ProviderRecoveryInput) {
  return yield* Effect.gen(function* () {
    const kernel = yield* Kernel
    let notices = 0
    let previous = 0
    for (const minutes of input.dueMinutes) {
      // Each notice is due `minutes` after the failure, not after the notice before it: 5, 10 and 20 from the review.
      yield* awaitTimer({ duration: `${minutes - previous} minutes` }, { key: `notice-${minutes}` })
      previous = minutes
      const due = yield* stateAtDue(options, kernel, input)
      if (due.cancelled) return { state: 'cancelled' as const, notices, reason: due.reason } satisfies ProviderRecoveryOutcome
      // One notice per instant, committed as an activity: a redrive replays the id it recorded instead of posting twice.
      yield* activity(
        `notice-${minutes}`,
        kernel.invoke(notificationsSend, {
          participant: ownerParticipant(options),
          ...noticeOf(input, minutes),
          source: { kind: 'fleet-provider-recovery', id: `recovery:${input.failedRunId}` },
        }),
        { output: Schema.Struct({ id: Schema.String }), idempotencyKey: `notice:${input.failedRunId}:${minutes}` },
      )
      notices += 1
    }

    return { state: 'completed' as const, notices, reason: null } satisfies ProviderRecoveryOutcome
  })
})

/** An agent, a guest, another peer or a restricted transport caller is refused before anything is created. */
const authorizationOf = Effect.fn('fleet provider recovery authority')(function* (options: ProviderRecoveryOptions) {
  return yield* Effect.gen(function* () {
    const invocation = yield* CurrentInvocation
    const grant = yield* CallerGrant
    const ownerSession = yield* CallerOwner
    const id = invocation.participant.id
    const denied = (reason: string, hint: string) => new OperationDenied({ operationId: fleetOrdersRetryReview.id, by: id, reason, hint })
    if (invocation.participant.kind === 'agent')
      return yield* Effect.fail(
        denied(
          'an agent never opens its own provider backup',
          'Ask the installation owner to open it: the notice asks a person to review the attempt, and an agent is never that person.',
        ),
      )
    if (grant !== undefined && !ownerSession)
      return yield* Effect.fail(
        denied(
          'only the installation owner, on their own session, opens a provider backup',
          'Run it from the owner’s session, or from the exact trigger the owner configured on this pinned project.',
        ),
      )
    if (id !== options.ownerId && id !== 'local' && id !== options.triggerParticipant)
      return yield* Effect.fail(
        denied(
          `${id} is not the installation owner and not the approved provider-recovery trigger`,
          `Ask ${options.ownerId} to open the backup, or configure that id as the trigger: nobody else decides when a possibly-effected turn is retried.`,
        ),
      )
  })
})

/** The one durable id a failed attempt's backup is started under, so a repeat finds it instead of a second lineage. */
export const recoveryRunIdOf = (failedRunId: string) => `recovery-${failedRunId}`

const hold = (input: {
  readonly failedRunId: string
  readonly itemId?: string | null
  readonly gatewayStatus?: number | null
  readonly dueMinutes: ReadonlyArray<number>
  readonly message: string
  readonly hint: string
}): RetryReviewOutcome => ({
  state: 'hold',
  failedRunId: input.failedRunId,
  itemId: input.itemId ?? null,
  recoveryRunId: null,
  gatewayStatus: input.gatewayStatus ?? null,
  dueMinutes: input.dueMinutes,
  message: input.message,
  hint: input.hint,
})

/**
 * The local plugin: one operation, one run kind, and the wiring that makes them reachable from the CLI, MCP and other
 * plugins. Load it in the owner's runtime with the owner and the native orders that owner allowed reminders for.
 */
export const providerRecoveryPlugin = (options: ProviderRecoveryOptions) => {
  const dueMinutes = [...(options.dueMinutes ?? recoveryDueMinutes)]
  return definePlugin({
    id: 'fleet-provider-recovery',
    version: '0.1.0',
    operations: [fleetOrdersRetryReview],
    setup: Effect.succeed([
      contribute(fleetOrdersRetryReview).impl({
        name: 'owner-gated',
        run: input =>
          Effect.gen(function* () {
            const kernel: KernelShape = yield* Kernel
            yield* authorizationOf(options)
            const detail = yield* kernel.invoke(runsGet, { runId: input.runId }).pipe(Effect.option)
            if (Option.isNone(detail))
              return hold({
                failedRunId: input.runId,
                dueMinutes,
                message: `No run ${input.runId} exists in this installation`,
                hint: 'Read `notre runs list` and pass the failed attempt it prints: a backup needs a real attempt.',
              })
            const run = detail.value
            if (run.state !== 'failed')
              return hold({
                failedRunId: input.runId,
                dueMinutes,
                message: `The run ${input.runId} is ${run.state}, not failed`,
                hint: 'Only a terminal failure earns a backup: a running, completed or cancelled run has nothing to review.',
              })
            const unsupported = unsupportedReasonOf(run.reason)
            if (unsupported !== null) return hold({ failedRunId: input.runId, gatewayStatus: gatewayStatusOf(run.reason), dueMinutes, ...unsupported })
            const status = gatewayStatusOf(run.reason)
            if (status === null)
              return hold({
                failedRunId: input.runId,
                dueMinutes,
                message: 'The attempt did not name a recoverable provider status',
                hint: 'Only a terminal Vibe 502, 503 or 504 earns this backup: read the run and decide yourself.',
              })
            const record = yield* kernel.invoke(runsRecord, { runId: input.runId }).pipe(Effect.option)
            if (Option.isNone(record) || !record.value.recorded)
              return hold({
                failedRunId: input.runId,
                gatewayStatus: status,
                dueMinutes,
                message: `The run ${input.runId} keeps no record, so its hand-back is not complete`,
                hint: 'A backup needs the dispatch intent and the recorded model step: `notre doctor` can say why records are off (runs.records).',
              })
            const recorded = attemptRecordOf(record.value)
            if (!recorded.complete)
              return hold({
                failedRunId: input.runId,
                gatewayStatus: status,
                dueMinutes,
                message: `The run ${input.runId} did not hand back completely: its dispatch intent or recorded workspace is missing`,
                hint: 'A turn that never journaled its dispatch or model step may have run nothing or everything — inspect it yourself; no backup is opened.',
              })
            const threadId = run.threadId
            if (threadId === null)
              return hold({
                failedRunId: input.runId,
                gatewayStatus: status,
                dueMinutes,
                message: `The run ${input.runId} names no thread, so it belongs to no native order`,
                hint: 'Read `notre runs show <runId>` for the attempt’s thread: a backup is tied to the order it belongs to.',
              })
            const item = yield* attemptOf(kernel, threadId)
            if (Option.isNone(item))
              return hold({
                failedRunId: input.runId,
                gatewayStatus: status,
                dueMinutes,
                message: `No backlog item links thread ${threadId} as its attempt`,
                hint: 'Only a native order attempt earns a backup: start it from the order (`backlog.start`), or match the item that owns this thread.',
              })
            if (!options.orders.includes(item.value.id))
              return hold({
                failedRunId: input.runId,
                itemId: item.value.id,
                gatewayStatus: status,
                dueMinutes,
                message: `The native order ${item.value.id} is not in this plugin’s allowlist`,
                hint: `Add ${item.value.id} to the orders this installation owner allowed, or review the attempt yourself: an order nobody approved opens nothing.`,
              })
            const revision = yield* kernel.invoke(workspacesRevision, { thread: threadId }).pipe(Effect.option)
            if (recorded.revision !== null && (Option.isNone(revision) || revision.value.commitId !== recorded.revision))
              return hold({
                failedRunId: input.runId,
                itemId: item.value.id,
                gatewayStatus: status,
                dueMinutes,
                message: `The workspace of thread ${threadId} moved past the revision the attempt recorded`,
                hint: 'A backup describes the attempt a person reviewed: bring the workspace back, or inspect the moved tree yourself before retrying.',
              })
            const recoveryRunId = recoveryRunIdOf(input.runId)
            const existing = yield* kernel.invoke(runsGet, { runId: recoveryRunId }).pipe(Effect.option)
            if (Option.isSome(existing))
              return {
                state: 'existing',
                failedRunId: input.runId,
                itemId: item.value.id,
                recoveryRunId,
                gatewayStatus: status,
                dueMinutes,
                message: `The backup for attempt ${input.runId} already exists at ${recoveryRunId}`,
                hint: 'Read `notre runs show <recoveryRunId>` for the notices it posted and what cancelled it: this attempt opens nothing more.',
              } satisfies RetryReviewOutcome
            const recoveryInput: ProviderRecoveryInput = {
              failedRunId: input.runId,
              itemId: item.value.id,
              threadId,
              account: recorded.account,
              revision: recorded.revision,
              status,
              dueMinutes,
            }
            yield* kernel.invoke(runsStart, { kind: providerRecoveryKind, runId: recoveryRunId, threadId, input: recoveryInput }).pipe(
              Effect.mapError(
                error =>
                  new OperationDenied({
                    operationId: fleetOrdersRetryReview.id,
                    by: 'run start',
                    reason: `the backup for attempt ${input.runId} could not be started (${error.message})`,
                    hint: `Read \`notre runs get ${recoveryRunId}\` and resume it (\`notre runs resume ${recoveryRunId}\`): the backup is never opened twice.`,
                  }),
              ),
            )

            return {
              state: 'watching',
              failedRunId: input.runId,
              itemId: item.value.id,
              recoveryRunId,
              gatewayStatus: status,
              dueMinutes,
              message: `The backup for attempt ${input.runId} watches at ${dueMinutes.join(', ')} minutes; a person reviews the attempt before anything is retried`,
              hint: `Approve nothing: the notices ask you to read \`notre runs show ${input.runId}\` and the workspace, then retry with agent.run in thread ${threadId}.`,
            } satisfies RetryReviewOutcome
          }),
      }),
      ...[
        runKind({
          kind: providerRecoveryKind,
          description:
            'One owner backup for a native order attempt that failed on a terminal Vibe 5xx: one notice at 5, 10 and 20 minutes, each re-reading the attempt, revision, order and newer runs, and never a retry.',
          startOperation: fleetOrdersRetryReview.id,
          input: ProviderRecoveryInput,
          output: ProviderRecoveryOutcome,
          run: input => recoveryBody(options, input),
        }),
      ]
        .flat()
        .map(whenLoaded),
    ]),
  })
}
