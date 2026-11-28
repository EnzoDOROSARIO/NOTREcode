import {
  type Invocation,
  type KernelShape,
  Kernel,
  KernelHandle,
  CurrentInvocation,
  contribute,
  definePlugin,
  minIdPrefix,
  resolveIdPrefix,
  whenLoaded,
  withInvocation,
} from '@maocode/kernel'
import type { Participant } from '@maocode/kernel'
import { type CheckRun, checksDone, checksRun, NoChecksDeclared } from '@maocode/project-checks/contracts'
import { activity, RunScope, runKind } from '@maocode/runs/authoring'
import { runsCancel, runsGet, runsStart, type RunSummary } from '@maocode/runs/contracts'
import { migrate } from '@maocode/storage-sqlite'
import { messagesSend, type ParticipantRef } from '@maocode/threads/contracts'
import { workspacesGet, workspacesIntegrate } from '@maocode/workspace-jj/contracts'
import { Cause, Clock, Effect, Option, PubSub, Schema, Stream } from 'effect'
import { SqlClient } from 'effect/sql'
import {
  type IntegrationEntry,
  IntegrationIdInvalid,
  IntegrationNotCancellable,
  IntegrationNotFound,
  IntegrationStorageFailure,
  IntegrationQueueOptions,
  type IntegrationStatus,
  IntegrationWorkspaceUnavailable,
  integrationsCancel,
  integrationsEnqueue,
  integrationsList,
  integrationsWatch,
  isSettled,
  operations,
} from './contracts.ts'
import { exposures } from './exposures.ts'
import { type ParkedStatus, parkedStatuses, publishParkedIntegration } from './notification.ts'
import { makeEntryStore, migrations } from './store.ts'

/** Whether a settled entry parked: the only outcome its requester hears about. */
const isParked = (status: IntegrationStatus): status is ParkedStatus => parkedStatuses.some(parked => parked === status)

const runKindId = 'integrations.entry'
const serviceId = 'service:integrations'

/** What a landing run needs: the entry, and the target to drain again when it ends. */
const EntryRunInput = Schema.Struct({
  entryId: Schema.String,
  thread: Schema.String,
  target: Schema.String,
  description: Schema.optionalKey(Schema.String),
})
type EntryRunInput = typeof EntryRunInput.Type

const EntryRunOutput = Schema.Struct({
  // `requeued` is not a settled status: the entry went back in line because its base moved under the landing.
  status: Schema.Literals(['landed', 'conflicted', 'refused', 'skipped', 'failed', 'requeued']),
  note: Schema.NullOr(Schema.String),
})
type EntryRunOutput = typeof EntryRunOutput.Type
/** What a landing run settles an entry with: `requeued` is the one status that leaves it queued. */
type SettledRunStatus = Exclude<EntryRunOutput['status'], 'requeued'>

/** `workspaces.integrate`'s answer with `land: false`, a typed failure turned into data so no failure escapes an activity. */
const RebaseOutput = Schema.Struct({
  upToDate: Schema.Boolean,
  conflicts: Schema.Array(Schema.String),
  baseCommits: Schema.Record(Schema.String, Schema.String),
  note: Schema.NullOr(Schema.String),
  error: Schema.NullOr(Schema.String),
})

const ChecksOutput = Schema.Struct({
  verdict: Schema.Literals(['passed', 'skipped', 'refused']),
  checkRunId: Schema.NullOr(Schema.String),
  reason: Schema.String,
  /** The checks that failed in the batch and passed in the isolated rerun: the landing accepted a flake, and names it. */
  flaky: Schema.Array(Schema.String).pipe(Schema.withDecodingDefaultKey(Effect.succeed<ReadonlyArray<string>>([]))),
  /** The required checks that failed last: the rerun's failures when it ran, the batch's otherwise. */
  failed: Schema.Array(Schema.String).pipe(Schema.withDecodingDefaultKey(Effect.succeed<ReadonlyArray<string>>([]))),
})
type ChecksOutput = typeof ChecksOutput.Type

/** The landing answer, likewise turned into data. */
const LandOutput = Schema.Struct({
  baseAdvanced: Schema.Boolean,
  baseMoved: Schema.Boolean,
  note: Schema.NullOr(Schema.String),
  error: Schema.NullOr(Schema.String),
})

const ErrorInfo = Schema.Struct({
  _tag: Schema.optionalKey(Schema.String),
  message: Schema.optionalKey(Schema.String),
  hint: Schema.optionalKey(Schema.String),
})
const decodeErrorInfo = Schema.decodeUnknownOption(ErrorInfo)

/** What a failure tells the reader: its tag plus its hint, or its message when it carries none. */
const describeFailure = (error: unknown) =>
  Option.match(decodeErrorInfo(error), {
    onNone: () => String(error),
    onSome: info => {
      const detail = info.hint ?? info.message
      return detail === undefined ? (info._tag ?? 'Error') : `${info._tag ?? 'Error'}: ${detail}`
    },
  })

/** A stored participant as a kernel `Participant`: `installation` is absent when a row has none. */
const asParticipant = (ref: ParticipantRef): Participant =>
  ref.installation === null ? { id: ref.id, kind: ref.kind } : { id: ref.id, kind: ref.kind, installation: ref.installation }

/** The person an invocation works for: a person is themselves, an agent or automation the person behind it. */
const personBehind = (participant: Participant): ParticipantRef => {
  if (participant.kind === 'human') return { id: participant.id, kind: 'human', installation: participant.installation ?? null }
  return participant.onBehalfOf === undefined
    ? { id: participant.id, kind: participant.kind, installation: participant.installation ?? null }
    : personBehind(participant.onBehalfOf)
}

const conflictLine = (revision: { readonly changeId: string; readonly description: string }) =>
  `${revision.changeId} ${revision.description.trim() === '' ? '(no description)' : revision.description}`

const parkedNote = (entry: IntegrationEntry, conflicts: ReadonlyArray<string>) =>
  `Integration ${entry.id.slice(0, 8)} onto ${entry.base} parked: the rebase left conflicts in ${conflicts.join(', ')}. Resolve them in the thread workspace (\`jj status\`, \`jj resolve\`), snapshot (\`mao workspaces snapshot ${entry.thread}\`), then \`mao integrations enqueue ${entry.thread}\`.`

const refusedText = (entry: IntegrationEntry, reason: string) =>
  entry.checkRunId === null
    ? `Integration ${entry.id.slice(0, 8)} onto ${entry.base} parked: the checks could not run: ${reason}. Fix the project checks (\`mao checks list\`), then \`mao integrations enqueue ${entry.thread}\`.`
    : `Integration ${entry.id.slice(0, 8)} onto ${entry.base} parked: the checks failed: ${reason}. Read the receipt with \`mao checks get ${entry.checkRunId}\`, fix, then enqueue again.`

const failedText = (entry: IntegrationEntry, note: string | null) =>
  `Integration ${entry.id.slice(0, 8)} onto ${entry.base} could not land: ${note ?? 'the landing did not say why'}. Enqueue again.`

const flakyText = (entry: IntegrationEntry, flaky: ReadonlyArray<string>) =>
  `Integration ${entry.id.slice(0, 8)} onto ${entry.base} landed with a flake: ${flaky.join(', ')} failed in the batch and passed alone. Read the receipt with \`mao checks get\` if it fails again.`

const exhaustedText = (entry: IntegrationEntry, note: string | null) =>
  `Integration ${entry.id.slice(0, 8)} onto ${entry.base} could not land: its base moved under all ${entry.attempts} attempt(s) (\`integration-queue.maxAttempts\`). ${note ?? 'the landing did not say why'} Enqueue again once the base settles.`

const recoveryText = (entry: IntegrationEntry) =>
  entry.status === 'conflicted'
    ? parkedNote(entry, entry.conflicts)
    : entry.status === 'refused'
      ? refusedText(entry, entry.note ?? 'a required check failed')
      : failedText(entry, entry.note)

/**
 * The integration queue: opt-in (`enabledByDefault: false` at the builtin). `integrations.enqueue` records an entry and
 * forks a pump; the pump claims one entry per target (SQLite enforces `integration_one_running`), sets the entry's run
 * id and starts the durable run `integrations.entry`, which rebases with `land: false`, runs the project checks, then
 * lands with `expectedBaseCommits` from the rebase. A conflict or a failing check parks the entry and posts the
 * recovery to the thread; a base that moved under the landing requeues the same entry while its attempts last. Setup needs the `SqlClient`; it uses workspace-jj, runs, project-checks, threads
 * and inbox when they are loaded.
 */
export const integrationQueuePlugin = (options: IntegrationQueueOptions = {}) =>
  definePlugin({
    id: 'integration-queue',
    version: '0.1.0',
    operations,
    setup: Effect.gen(function* () {
      const settings = yield* Schema.decodeUnknownEffect(IntegrationQueueOptions)(options)
      const sql = yield* SqlClient.SqlClient
      yield* migrate({ plugin: 'integration-queue', migrations })
      const store = makeEntryStore(sql)
      // Watchers only need the current entries: a slow one loses old changes, never the newest.
      const changes = yield* PubSub.sliding<IntegrationEntry>(64)
      const handle = yield* KernelHandle
      const forkScope = yield* Effect.scope
      const paused = settings.paused === true
      const requireChecks = settings.requireChecks === true
      const notify = settings.notify !== false
      // Attempts one entry gets when the base moves under it: two by default, the first attempt and one more.
      const maxAttempts = settings.maxAttempts ?? 2
      // Run ids a queue pump in this process is driving right now. The run's own `ensuring` only pumps when it ended a
      // run nobody here drives (one a restart recovered); otherwise the pump that started it continues the loop itself.
      const driving = new Set<string>()

      const serviceInvocation = (entry: IntegrationEntry): Invocation => ({
        participant: { id: serviceId, kind: 'service', onBehalfOf: asParticipant(entry.requestedBy) },
        scope: { thread: entry.thread },
        correlationId: `integration:${entry.id}`,
      })

      /** Settles an entry once and tells watchers; a replay or a second process settles nothing twice. */
      const settle = (
        entry: IntegrationEntry,
        outcome: {
          readonly status: IntegrationStatus
          readonly note: string | null
          readonly conflicts?: ReadonlyArray<string> | undefined
          readonly checkRunId?: string | null | undefined
          readonly failedChecks?: ReadonlyArray<string> | undefined
        },
      ) =>
        Effect.gen(function* () {
          const now = yield* Clock.currentTimeMillis
          const settled = yield* store.settle({
            id: entry.id,
            status: outcome.status,
            note: outcome.note,
            conflicts: outcome.conflicts ?? entry.conflicts,
            checkRunId: outcome.checkRunId ?? entry.checkRunId,
            failedChecks: outcome.failedChecks,
            now,
          })
          if (settled !== undefined) yield* PubSub.publish(changes, settled)
          return settled ?? entry
        })

      /**
       * Puts a running entry back in line because the base moved under its landing: one attempt more, the same row, and
       * the same place in the queue. The pump that started the run claims it again.
       */
      const requeue = (entry: IntegrationEntry, note: string | null) =>
        Effect.gen(function* () {
          const requeued = yield* store.requeue({ id: entry.id, note })
          if (requeued !== undefined) yield* PubSub.publish(changes, requeued)
          return requeued ?? entry
        })

      /** Best effort: a missing plugin or a local failure is logged, never a reason to fail the run. */
      const notifyEntry = (entry: IntegrationEntry) =>
        Effect.gen(function* () {
          if (!notify || !isParked(entry.status)) return false
          const kernel = yield* Kernel
          const text = recoveryText(entry)
          const as = serviceInvocation(entry)
          const threads = yield* Effect.option(kernel.operation(messagesSend.id))
          if (Option.isSome(threads))
            yield* kernel.invoke(messagesSend, { thread: entry.thread, parts: [{ _tag: 'Text', text }] }).pipe(
              withInvocation(as),
              Effect.catchCause(cause =>
                Effect.logWarning(
                  `integration ${entry.id}: the recovery was not posted to thread ${entry.thread}; it is still ${entry.status}, read it with \`mao integrations list\``,
                  cause,
                ),
              ),
            )
          // One neutral event: a center stores it if one is loaded, and nothing happens when it is not.
          yield* publishParkedIntegration({
            participant: entry.requestedBy,
            title: `Integration ${entry.id.slice(0, 8)} ${entry.status}`,
            body: text,
            thread: entry.thread,
            entry: entry.id,
            status: entry.status,
          }).pipe(
            withInvocation(as),
            Effect.catchCause(cause =>
              Effect.logWarning(
                `integration ${entry.id}: the requester was not notified; it is still ${entry.status}, read it with \`mao integrations list\``,
                cause,
              ),
            ),
          )
          return true
        }).pipe(Effect.catchCause(cause => Effect.as(Effect.logWarning(`integration ${entry.id}: the recovery was not posted`, cause), false)))

      const checksUnavailable = (reason: string): ChecksOutput => ({
        verdict: requireChecks ? 'refused' : 'skipped',
        checkRunId: null,
        reason,
        flaky: [],
        failed: [],
      })

      /** A checks run that died leaves no receipt: no landing, and the cause goes into the entry's note. */
      const checksCrashed = (cause: unknown): ChecksOutput => ({
        verdict: 'refused',
        checkRunId: null,
        reason: `the checks crashed before deciding: ${describeFailure(cause)}`,
        flaky: [],
        failed: [],
      })

      /** The required checks a receipt says failed, in declared order: the isolated rerun runs exactly these. */
      const failingChecks = (receipt: CheckRun) => receipt.results.filter(result => result.required && result.status !== 'passed').map(result => result.checkId)

      /**
       * Runs the project checks on the rebased tree; no declared checks is data, not a failure. A batch that fails is
       * rerun once, alone: exactly the checks that failed, so the isolated run answers after one command and no second
       * rerun follows however it ends (`gates.ts` classifies a land's flakes the same way). The rerun passing is a
       * `FLAKY_UNDER_LOAD`-style flake: the entry lands and says so; failing again is a real red.
       */
      const runChecks = (kernel: KernelShape, entry: IntegrationEntry) => {
        const attempt = (checkIds?: ReadonlyArray<string>) =>
          Effect.gen(function* () {
            const receipt = yield* kernel.invoke(
              checksRun,
              checkIds === undefined ? { threadId: entry.thread } : { threadId: entry.thread, checks: [...checkIds] },
            )
            const done = yield* kernel.invoke(checksDone, { threadId: entry.thread })
            return { receipt, done }
          })
        return Effect.gen(function* () {
          if (Option.isNone(yield* Effect.option(kernel.operation(checksRun.id)))) return checksUnavailable('no project-checks plugin is loaded')
          return yield* attempt(settings.checks === undefined ? undefined : [...settings.checks]).pipe(
            Effect.flatMap(first => {
              const failed = failingChecks(first.receipt)
              if (first.done.done)
                return Effect.succeed({
                  verdict: 'passed' as const,
                  checkRunId: first.receipt.id,
                  reason: first.done.reason,
                  flaky: [],
                  failed: [],
                } satisfies ChecksOutput)
              // A receipt that is not done without a failed check (a stale revision, a skipped required check) has nothing
              // to rerun: the reason says what to fix.
              if (failed.length === 0)
                return Effect.succeed({
                  verdict: 'refused' as const,
                  checkRunId: first.receipt.id,
                  reason: first.done.reason,
                  flaky: [],
                  failed,
                } satisfies ChecksOutput)
              return Effect.map(attempt(failed), second =>
                second.done.done
                  ? ({
                      verdict: 'passed' as const,
                      checkRunId: second.receipt.id,
                      reason: second.done.reason,
                      flaky: failed,
                      failed: [],
                    } satisfies ChecksOutput)
                  : ({
                      verdict: 'refused' as const,
                      checkRunId: second.receipt.id,
                      reason: second.done.reason,
                      flaky: [],
                      failed: failingChecks(second.receipt),
                    } satisfies ChecksOutput),
              )
            }),
            Effect.catchTag('NoChecksDeclared', (error: NoChecksDeclared) => Effect.succeed(checksUnavailable(error.message))),
            // Only `NoChecksDeclared` and a missing plugin mean "nothing to check". A crash or a storage failure leaves no
            // verdict, so the landing is refused with its cause instead of going ahead untested.
            Effect.catchCause(cause => Effect.succeed(checksCrashed(Cause.squash(cause)))),
          )
        })
      }

      /** The run ended: continue its target's queue, unless the pump that started it is still here and will loop itself. */
      const pumpAfterRun = (runId: Option.Option<string>, target: string) =>
        Effect.gen(function* () {
          if (Option.exists(runId, current => driving.has(current))) return
          const kernel = yield* Kernel
          yield* Effect.forkIn(drain(kernel, target), forkScope)
        })

      /** A run that ended without settling its entry (it failed, was cancelled, or its driver died) settles it here. */
      const settleAfterRun = (entry: IntegrationEntry, run: RunSummary) =>
        run.state === 'cancelled'
          ? settle(entry, { status: 'cancelled', note: 'the run was cancelled' })
          : settle(entry, { status: 'failed', note: `run ${run.runId} ended ${run.state}${run.reason === null ? '' : `: ${run.reason}`}` })

      /** One landing at a time per target: claim the oldest queued entry, run it, then look again. */
      const drainLoop = (kernel: KernelShape, target: string): Effect.Effect<void, IntegrationStorageFailure> =>
        Effect.gen(function* () {
          if (paused) return
          const claimed = yield* store.claimNext(target, yield* Clock.currentTimeMillis)
          if (claimed === undefined) return
          // One run per attempt: a requeued entry starts a new run, and a settled run id cannot be reused.
          const runId = `integration:${claimed.id}:${claimed.attempts + 1}`
          yield* store.setRunId(claimed.id, runId)
          yield* PubSub.publish(changes, { ...claimed, status: 'running', runId, startedAt: claimed.startedAt })
          const runBase = { entryId: claimed.id, thread: claimed.thread, target: claimed.target }
          const input: EntryRunInput = claimed.description === null ? runBase : { ...runBase, description: claimed.description }
          driving.add(runId)
          const started = yield* Effect.result(
            kernel
              .invoke(runsStart, { kind: runKindId, input, threadId: claimed.thread, runId })
              .pipe(withInvocation(serviceInvocation(claimed)), Effect.ensuring(Effect.sync(() => driving.delete(runId)))),
          )
          const after = yield* store.get(claimed.id)
          if (after !== undefined && !isSettled(after.status)) {
            if (started._tag === 'Failure') yield* settle(after, { status: 'failed', note: `the run did not start: ${describeFailure(started.failure)}` })
            // `queued` again means the run requeued it on purpose: the loop claims it next, it is not a lost run.
            else if (after.status !== 'queued') yield* settleAfterRun(after, started.success)
          }
          return yield* drainLoop(kernel, target)
        })

      /** One pump per target: the loop above, as the unit of work a span (and the test) can count. */
      const drain = (kernel: KernelShape, target: string): Effect.Effect<void, never, never> =>
        drainLoop(kernel, target).pipe(
          Effect.withSpan('integration queue drain', { attributes: { target } }),
          Effect.catchCause(cause => Effect.logWarning(`integration target ${target}: the queue could not claim its next entry`, cause)),
        )

      /** A `running` entry a restart found: settle it, or leave it to the run that still drives it. */
      const recoverOne = (kernel: KernelShape, entry: IntegrationEntry) =>
        Effect.gen(function* () {
          if (entry.runId === null) return yield* settle(entry, { status: 'failed', note: 'the queue stopped before the run started' })
          const detail = yield* Effect.result(kernel.invoke(runsGet, { runId: entry.runId }))
          if (detail._tag === 'Failure')
            return yield* settle(entry, { status: 'failed', note: `run ${entry.runId} cannot be read: ${describeFailure(detail.failure)}` })
          const run = detail.success
          if (['queued', 'running', 'waiting', 'waitingApproval', 'paused'].includes(run.state)) return
          const output = yield* Effect.result(Schema.decodeUnknownEffect(EntryRunOutput)(run.output))
          // A requeued entry is queued again, not settled: the boot pump below drains it like any other queued entry.
          if (output._tag === 'Success' && output.success.status !== 'requeued')
            return yield* settle(entry, { status: output.success.status, note: output.success.note })
          return yield* settleAfterRun(entry, run)
        }).pipe(Effect.catchCause(cause => Effect.logWarning(`integration ${entry.id}: it could not be recovered`, cause)))

      const workspaceOf = (kernel: KernelShape, thread: string) =>
        Effect.gen(function* () {
          if (Option.isNone(yield* Effect.option(kernel.operation(workspacesGet.id))))
            return yield* new IntegrationWorkspaceUnavailable({
              message: `thread ${thread} has no workspace to integrate`,
              hint: 'Enable the workspace plugin (workspace-jj) so a thread has a workspace to land.',
            })
          return yield* kernel.invoke(workspacesGet, { thread }).pipe(
            Effect.mapError(
              error =>
                new IntegrationWorkspaceUnavailable({
                  message: `thread ${thread} has no workspace to integrate: ${describeFailure(error)}`,
                  hint: `Create it first (\`mao workspaces create ${thread} --project <path>\`), then enqueue again.`,
                }),
            ),
          )
        })

      const enqueue = (input: typeof integrationsEnqueue.input.Type) =>
        Effect.gen(function* () {
          const kernel = yield* Kernel
          const invocation = yield* CurrentInvocation
          const existing = yield* store.active(input.thread)
          if (existing !== undefined) return existing
          const workspace = yield* workspaceOf(kernel, input.thread)
          const entry: IntegrationEntry = {
            id: crypto.randomUUID(),
            thread: input.thread,
            project: workspace.project,
            base: workspace.base,
            target: `${workspace.project}#${workspace.base}`,
            status: 'queued',
            attempts: 0,
            runId: null,
            description: input.description ?? null,
            requestedBy: personBehind(invocation.participant),
            enqueuedAt: yield* Clock.currentTimeMillis,
            startedAt: null,
            settledAt: null,
            checkRunId: null,
            conflicts: [],
            failedChecks: [],
            note: null,
          }
          yield* store.insert(entry)
          yield* PubSub.publish(changes, entry)
          // `runs.start` drives synchronously: never on the caller's fiber, or a one-shot CLI would exit before the landing.
          yield* Effect.forkIn(drain(kernel, entry.target), forkScope)
          return entry
        })

      /**
       * The entry `raw` names: the full uuid, or any unique prefix of at least 8 characters, which is what
       * `integrations.list` prints. A short or shared prefix is refused with what to type instead.
       */
      const resolveEntry = (raw: string) =>
        Effect.gen(function* () {
          const resolution = yield* resolveIdPrefix({
            raw,
            candidates: prefix => Effect.map(store.matching(prefix), entries => entries.map(entry => entry.id)),
          })
          if (resolution._tag === 'TooShort')
            return yield* new IntegrationIdInvalid({
              id: resolution.prefix,
              reason: 'too-short',
              matches: [],
              message: `integration id ${resolution.prefix} is too short to name one entry`,
              hint: `Pass at least the first ${minIdPrefix} characters \`mao integrations list\` prints, or the full id.`,
            })
          if (resolution._tag === 'Ambiguous')
            return yield* new IntegrationIdInvalid({
              id: resolution.prefix,
              reason: 'ambiguous',
              matches: resolution.candidates,
              message: `integration id ${resolution.prefix} matches ${resolution.candidates.length} entries`,
              hint: `Pass a longer prefix or the full id: ${resolution.candidates.join(', ')}.`,
            })
          if (resolution._tag === 'None')
            return yield* new IntegrationNotFound({
              id: resolution.prefix,
              message: `no integration ${resolution.prefix}`,
              hint: 'List the queue with `mao integrations list`.',
            })
          const entry = yield* store.get(resolution.id)
          if (entry === undefined)
            return yield* new IntegrationNotFound({
              id: resolution.id,
              message: `no integration ${resolution.id}`,
              hint: 'List the queue with `mao integrations list`.',
            })
          return entry
        })

      const cancel = (input: typeof integrationsCancel.input.Type) =>
        Effect.gen(function* () {
          const kernel = yield* Kernel
          const entry = yield* resolveEntry(input.id)
          if (isSettled(entry.status))
            return yield* new IntegrationNotCancellable({
              id: entry.id,
              status: entry.status,
              message: `integration ${input.id.trim()} is already ${entry.status}`,
              hint: 'A settled entry is final; enqueue the thread again to try once more.',
            })
          if (entry.status === 'queued') return yield* settle(entry, { status: 'cancelled', note: 'cancelled before it started' })
          if (entry.runId !== null) yield* kernel.invoke(runsCancel, { runId: entry.runId }).pipe(withInvocation(serviceInvocation(entry)), Effect.ignore)
          return (yield* store.get(entry.id)) ?? entry
        })

      const watch = (input: typeof integrationsWatch.input.Type) =>
        Stream.unwrap(
          Effect.gen(function* () {
            const subscription = yield* PubSub.subscribe(changes)
            const current = yield* store.list({ ...input, limit: 500 })
            return Stream.concat(
              Stream.fromIterable(current),
              Stream.fromSubscription(subscription).pipe(
                Stream.filter(
                  entry => (input.thread === undefined || entry.thread === input.thread) && (input.target === undefined || entry.target === input.target),
                ),
              ),
            )
          }),
        )

      // A restart resumes the queue: first the entries a dead process left `running`, then every target that has work.
      // Wait for this generation's runs and workspace operations, not the generation being replaced.
      if (!paused)
        yield* Effect.forkIn(
          Effect.flatMap(handle.ready, kernel =>
            Effect.gen(function* () {
              yield* Effect.forEach(yield* store.running(), entry => recoverOne(kernel, entry), { discard: true, concurrency: 1 })
              yield* Effect.forEach(yield* store.targetsWithQueued(), target => Effect.forkIn(drain(kernel, target), forkScope), { discard: true })
            }),
          ).pipe(Effect.catchCause(cause => Effect.logWarning('integration queue: it could not resume at boot', cause))),
          forkScope,
        )

      return [
        contribute(integrationsEnqueue).impl({ name: 'sqlite', strength: 'default', run: enqueue }),
        contribute(integrationsList).impl({
          name: 'sqlite',
          strength: 'default',
          run: input => store.list({ ...input, limit: input.limit ?? 100 }),
        }),
        contribute(integrationsCancel).impl({ name: 'sqlite', strength: 'default', run: cancel }),
        contribute(integrationsWatch).impl({ name: 'pubsub', strength: 'default', run: watch }),
        ...runKind({
          kind: runKindId,
          description:
            'Lands one queued thread integration: rebase onto the current base without moving it, run the project checks on the rebased tree, then land only if the base did not move. A conflict or a failing check parks the entry and posts the recovery; a base that moved requeues the entry while attempts last. Runs only when the queue claimed the entry.',
          // The operation a user calls to queue one; the queue then starts this run. `runs.start` sits in `@default`, so
          // without the gate a paired device could rebase, check and land a thread in the owner's repository.
          startOperation: integrationsEnqueue.id,
          input: EntryRunInput,
          output: EntryRunOutput,
          run: input =>
            Effect.gen(function* () {
              const kernel = yield* Kernel
              const entry = yield* store.get(input.entryId)
              if (entry === undefined) return { status: 'failed' as const, note: `integration ${input.entryId} no longer exists` }
              /** Settles the entry with its recovery, journals the notification once, and reports the outcome. */
              const finish = (
                status: SettledRunStatus,
                note: string | null,
                extra: { readonly conflicts?: ReadonlyArray<string>; readonly checkRunId?: string | null; readonly failedChecks?: ReadonlyArray<string> },
              ) =>
                Effect.gen(function* () {
                  const settled = yield* settle(entry, { ...extra, status, note })
                  yield* activity('notify', () => notifyEntry(settled), { output: Schema.Boolean })
                  return { status, note } satisfies EntryRunOutput
                })
              const rebase = yield* activity(
                'rebase',
                Effect.gen(function* () {
                  const rebaseInput = { thread: entry.thread, land: false }
                  const result = yield* Effect.result(
                    kernel.invoke(workspacesIntegrate, input.description === undefined ? rebaseInput : { ...rebaseInput, description: input.description }),
                  )
                  if (result._tag === 'Failure') return { upToDate: false, conflicts: [], baseCommits: {}, note: null, error: describeFailure(result.failure) }
                  return {
                    upToDate: result.success.upToDate,
                    conflicts: result.success.conflicts.map(conflictLine),
                    baseCommits: result.success.baseCommits,
                    note: result.success.note,
                    error: null,
                  }
                }),
                { output: RebaseOutput },
              )
              if (rebase.error !== null) return yield* finish('failed', `the rebase failed: ${rebase.error}`, {})
              if (rebase.upToDate) return yield* finish('skipped', 'the workspace has no changes above its base', {})
              if (rebase.conflicts.length > 0) return yield* finish('conflicted', parkedNote(entry, rebase.conflicts), { conflicts: rebase.conflicts })
              const checks = yield* activity('checks', () => runChecks(kernel, entry), { output: ChecksOutput })
              if (checks.verdict === 'refused') return yield* finish('refused', checks.reason, { checkRunId: checks.checkRunId, failedChecks: checks.failed })
              const land = yield* activity(
                'land',
                Effect.gen(function* () {
                  const landInput = { thread: entry.thread, expectedBaseCommits: rebase.baseCommits }
                  const result = yield* Effect.result(
                    kernel.invoke(workspacesIntegrate, input.description === undefined ? landInput : { ...landInput, description: input.description }),
                  )
                  if (result._tag === 'Failure') return { baseAdvanced: false, baseMoved: false, note: null, error: describeFailure(result.failure) }
                  return { baseAdvanced: result.success.baseAdvanced, baseMoved: result.success.baseMoved, note: result.success.note, error: null }
                }),
                { output: LandOutput },
              )
              if (land.error !== null) return yield* finish('failed', `the landing failed: ${land.error}`, {})
              if (land.baseAdvanced)
                return yield* finish('landed', checks.flaky.length === 0 ? null : flakyText(entry, checks.flaky), {
                  checkRunId: checks.checkRunId,
                  failedChecks: checks.flaky,
                })
              // A moved base is a lost race, not a dead end: requeue the same entry while it has attempts left, and only
              // park it for a person once the base has moved that many times.
              if (land.baseMoved && entry.attempts < maxAttempts) {
                const again = yield* requeue(entry, land.note)
                return { status: 'requeued' as const, note: again.note }
              }
              // A base that moved under every attempt needs a person; a landing that did nothing for another reason
              // (no local bookmark, an up-to-date base) says so in its own note.
              return yield* finish('failed', land.baseMoved ? exhaustedText(entry, land.note) : failedText(entry, land.note), {})
            }).pipe(
              Effect.ensuring(
                Effect.flatMap(Effect.serviceOption(RunScope), scope =>
                  pumpAfterRun(
                    Option.map(scope, current => current.runId),
                    input.target,
                  ),
                ),
              ),
            ),
        }),
        whenLoaded(exposures),
      ]
    }),
  })
