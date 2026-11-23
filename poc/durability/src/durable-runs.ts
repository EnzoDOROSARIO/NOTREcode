import { contribute, definePlugin, type InvokeError, Kernel, type OperationDef, type ResolutionError, type UnaryKind } from '@maocode/kernel'
import { Effect, Option, Schema } from 'effect'
import { Digest } from 'effect/crypto'
import { SqlClient } from 'effect/sql'
import { type JournalError, type JournalOptions, openJournal, type RunJournal, type StaleEpoch } from './journal.ts'
import {
  modelsInvoke,
  PlanDrift,
  RunInput,
  RunNotFound,
  type RunOutcome,
  runsResume,
  runsSignal,
  runsStart,
  type ToolResult,
  toolsExecute,
} from './operations.ts'
import { diffManifests, type PlanIdentity, planIdentity } from './plan-identity.ts'
import { type RunEvent, RunLifecycle, runMachine, type RunView } from './run-machine.ts'

/** Control flow: the run parked (approval wait, cancel, reject). Its state is already in the journal. */
class RunSuspended extends Schema.TaggedError<RunSuspended>()('RunSuspended', {}) {}

type DriveError = JournalError | StaleEpoch | RunSuspended | Schema.SchemaError | InvokeError

const pinnedOperations = [runsStart, runsResume, modelsInvoke, toolsExecute]
const machineEntry = `machine|${runMachine.id}@${runMachine.version ?? 'unversioned'}`
const terminal = new Set<RunView['state']>(['completed', 'failed', 'cancelled'])

const decodeRunInput = Schema.decodeUnknownSync(Schema.fromJsonString(RunInput))
const decodeManifest = Schema.decodeUnknownSync(Schema.fromJsonString(Schema.Array(Schema.String)))
const decodeSignalPayload = Schema.decodeUnknownSync(Schema.fromJsonString(Schema.Struct({ by: Schema.String, reason: Schema.String })))

const outcome = (runId: string, snapshot: string, output: string | null): RunOutcome => {
  const view = RunLifecycle.read(snapshot)
  return { runId, state: view.state, output, reason: view.reason, pendingApproval: view.pendingApproval }
}

const pinnedIdentity = planIdentity({ operations: pinnedOperations, extra: [machineEntry] })

const drive = (journal: RunJournal, identity: Effect.Effect<PlanIdentity, ResolutionError, Kernel>, runId: string, acceptDrift: boolean) =>
  Effect.gen(function* () {
    const kernel = yield* Kernel
    const row = yield* Effect.flatMap(journal.loadRun(runId), Option.match({ onNone: () => Effect.fail(new RunNotFound({ runId })), onSome: Effect.succeed }))
    if (terminal.has(RunLifecycle.read(row.snapshot).state)) return outcome(runId, row.snapshot, row.output)

    const current = yield* identity
    const drifted = current.hash !== row.plan_identity
    if (drifted && !acceptDrift) {
      const diff = diffManifests(decodeManifest(row.plan_manifest), current.manifest)
      return yield* new PlanDrift({
        runId,
        pinned: row.plan_identity,
        current: current.hash,
        ...diff,
        recovery:
          'Reinstall the pinned plugin versions listed in `missing`, or call runs.resume with acceptDrift: true to re-pin the run on the current plugins.',
      })
    }
    const epoch = yield* journal.claim(runId)
    if (drifted) yield* journal.repin({ runId, epoch, planIdentity: current.hash, planManifest: JSON.stringify(current.manifest) })
    // In-process pin: a reload during this drive does not change the behavior of the remaining activities.
    const pin = yield* Effect.acquireRelease(kernel.pin, held => held.release)
    const input = decodeRunInput(row.input)
    let snapshot = row.snapshot
    let output: string | null = null

    /** Ignores events the machine rejects, so re-applying a signal after a crash is harmless. */
    const transition = (event: RunEvent) =>
      Effect.gen(function* () {
        const step = RunLifecycle.apply(snapshot, event)
        if (!step.accepted) return step.view
        yield* journal.saveSnapshot({ runId, epoch, snapshot: step.persisted, ...(output === null ? {} : { output }) })
        snapshot = step.persisted
        return step.view
      })

    const drainSignals = Effect.gen(function* () {
      for (const signal of yield* journal.pendingSignals(runId)) {
        const payload = decodeSignalPayload(signal.payload)
        const view = RunLifecycle.read(snapshot)
        const approvalKey = `approval:${view.pendingApproval}`
        if (signal.kind === 'approve' && view.state === 'waitingApproval' && Option.isNone(yield* journal.findActivity(runId, approvalKey))) {
          yield* journal.commitActivity({ runId, epoch, key: approvalKey, result: JSON.stringify(payload.by) })
        }
        if (signal.kind === 'approve') yield* transition({ type: 'approve' })
        if (signal.kind === 'reject') yield* transition({ type: 'reject', reason: payload.reason })
        if (signal.kind === 'cancel') yield* transition({ type: 'cancel', reason: payload.reason })
        yield* journal.consumeSignal({ runId, epoch, signalId: signal.signal_id })
      }
      if (RunLifecycle.read(snapshot).state !== 'running') return yield* new RunSuspended()
    })

    const activity = <I, O, E>(key: string, operation: OperationDef<I, O, E, UnaryKind>, makeInput: Effect.Effect<I, DriveError>) =>
      Effect.gen(function* () {
        const committed = yield* journal.findActivity(runId, key)
        if (Option.isSome(committed)) return yield* Schema.decodeUnknownEffect(Schema.fromJsonString(operation.output))(committed.value)
        yield* drainSignals
        const result = yield* kernel.invoke(operation, yield* makeInput, { pin: pin.generation })
        const encoded = yield* Schema.encodeEffect(Schema.fromJsonString(operation.output))(result)
        yield* journal.commitActivity({ runId, epoch, key, result: encoded })
        return result
      })

    const approver = (key: string) =>
      Effect.flatMap(
        journal.findActivity(runId, `approval:${key}`),
        Option.match({ onNone: () => Effect.succeed(null), onSome: Schema.decodeUnknownEffect(Schema.fromJsonString(Schema.String)) }),
      )

    const toolCall = (step: { readonly key: string; readonly line: string }): Effect.Effect<typeof ToolResult.Type, DriveError> => {
      const key = `tool:${step.key}`
      const makeInput = Effect.map(approver(key), approvedBy => ({ path: input.path, line: step.line, idempotencyKey: `${runId}/${key}`, approvedBy }))
      return activity(key, toolsExecute, makeInput).pipe(
        Effect.catchTag('ApprovalRequired', () =>
          Effect.gen(function* () {
            yield* transition({ type: 'approvalRequested', activityKey: key })
            yield* drainSignals
            return yield* toolCall(step)
          }),
        ),
      )
    }

    const body = Effect.gen(function* () {
      if (RunLifecycle.read(snapshot).state === 'queued') yield* transition({ type: 'start' })
      const plan = yield* activity('model:plan', modelsInvoke, Effect.succeed({ prompt: input.prompt, phase: 'plan' as const }))
      for (const step of plan.steps) yield* toolCall(step)
      const summary = yield* activity('model:summary', modelsInvoke, Effect.succeed({ prompt: input.prompt, phase: 'summary' as const }))
      yield* drainSignals
      output = summary.text
      yield* transition({ type: 'finish' })
    })

    const fail = (error: { readonly _tag: string; readonly message: string }) =>
      Effect.asVoid(transition({ type: 'fail', reason: `${error._tag}: ${error.message}` }))
    yield* body.pipe(
      // oxlint-disable-next-line effect-antislop/no-silent-error-swallow -- RunSuspended is control flow: the parked state is already journaled
      Effect.catchTags({
        RunSuspended: () => Effect.void,
        OperationDenied: fail,
        ApprovalRequired: fail,
        InvalidInput: fail,
        ResolutionError: fail,
        SchemaError: fail,
      }),
    )
    return outcome(runId, snapshot, output)
  }).pipe(Effect.scoped, Effect.withSpan('run drive', { attributes: { runId } }))

/** Journals on the `SqlClient` and hashes plans with the `Digest` in context, both provided by the entry point. */
export const durableRunsPlugin = (options: { readonly journal?: JournalOptions; readonly version?: string } = {}) =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient
    const digest = yield* Digest.Digest
    const identity = Effect.provideService(pinnedIdentity, Digest.Digest, digest)
    return definePlugin({
      id: 'durable-runs',
      version: options.version ?? '0.1.0',
      operations: [runsStart, runsResume, runsSignal],
      setup: Effect.gen(function* () {
        const journal = yield* Effect.provideService(openJournal(options.journal), SqlClient.SqlClient, sql)
        return [
          contribute(runsStart).impl({
            name: 'journal',
            strength: 'default',
            run: input =>
              Effect.gen(function* () {
                const pinned = yield* identity
                yield* journal.createRun({
                  runId: input.runId,
                  input: JSON.stringify({ prompt: input.prompt, path: input.path }),
                  snapshot: RunLifecycle.initial(input.runId).persisted,
                  planIdentity: pinned.hash,
                  planManifest: JSON.stringify(pinned.manifest),
                })
                return yield* drive(journal, identity, input.runId, false)
              }),
          }),
          contribute(runsResume).impl({ name: 'journal', strength: 'default', run: input => drive(journal, identity, input.runId, input.acceptDrift) }),
          contribute(runsSignal).impl({
            name: 'journal',
            strength: 'default',
            run: input =>
              Effect.map(
                journal.recordSignal({
                  runId: input.runId,
                  signalId: input.signalId,
                  kind: input.kind,
                  payload: JSON.stringify({ by: input.by, reason: input.reason }),
                }),
                recorded => ({ recorded }),
              ),
          }),
        ]
      }),
    })
  })
