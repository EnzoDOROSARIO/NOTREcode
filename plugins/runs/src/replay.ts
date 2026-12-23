import { Kernel } from '@notrecode/kernel/kernel-service'
import { Cause, Effect, Option, Schema } from 'effect'
import { ApprovalDecision } from './approval.ts'
import {
  type PlanDriftReport,
  type RecordedPlugin,
  type RecordDifference,
  type ReplayDivergence,
  type JournalError,
  type ReplayReport,
  type RunNotFound,
  runsBody,
  RunSuspended,
  WaitOutcome,
} from './contracts.ts'
import { fingerprint } from './fingerprint.ts'
import type { EventRow, Journal, RunRow } from './journal.ts'
import { describe } from './run-control.ts'
import { RunLifecycle } from './run-machine.ts'
import { CurrentRunScope, type RunScopeShape } from './run-scope.ts'
import { RunRecords } from './records.ts'

const StoredApproval = Schema.Union([Schema.Struct({ decision: ApprovalDecision }), Schema.Struct({ value: Schema.String })])
const decodeStoredApproval = Schema.decodeUnknownEffect(Schema.fromJsonString(StoredApproval))
const decodeWaitOutcome = Schema.decodeUnknownEffect(Schema.fromJsonString(Schema.Struct({ value: WaitOutcome })))

/** The plugins the run started with (its record, else its pin) against the current generation. */
const planDriftOf = Effect.fn('plan drift of')(function* (row: RunRow, recorded: ReadonlyArray<RecordedPlugin>) {
  const kernel = yield* Kernel
  const generation = yield* kernel.generation

  if (generation.identity === row.pin_identity) return null
  const current = generation.plugins.map(plugin => ({ id: plugin.id, version: plugin.version, hash: plugin.hash ?? '' }))
  if (recorded.length > 0) {
    const differences = RunRecords.diffPlugins(recorded, current)
    const report: PlanDriftReport = {
      pinned: row.pin_identity,
      current: generation.identity,
      added: differences.filter(entry => entry.a === null).map(entry => entry.path.slice('plugins.'.length)),
      removed: differences.filter(entry => entry.b === null).map(entry => entry.path.slice('plugins.'.length)),
      changed: differences.filter(entry => entry.a !== null && entry.b !== null).map(entry => entry.explanation),
    }
    return report
  }
  // Without a record only the pinned `id@version` list is known; guard-only plugins are not in it, so compare those ids.
  const pinned = new Set(row.pin_plugins)
  const now = new Set(current.map(plugin => `${plugin.id}@${plugin.version}`))
  const pinnedIds = new Set(row.pin_plugins.map(entry => entry.slice(0, entry.lastIndexOf('@'))))
  const report: PlanDriftReport = {
    pinned: row.pin_identity,
    current: generation.identity,
    added: [...now].filter(entry => !pinned.has(entry) && pinnedIds.has(entry.slice(0, entry.lastIndexOf('@')))),
    removed: [...pinned].filter(entry => !now.has(entry)),
    changed: [],
  }
  return report
})

/** The one-line verdict of a replay. */
const summarize = (input: {
  readonly divergence: ReplayDivergence | undefined
  readonly outcome: ReplayReport['outcome']
  readonly drift: string
  readonly replayed: number
  readonly journaled: number
  readonly until: number | undefined
  readonly state: ReplayReport['state']
}): string => {
  if (input.divergence !== undefined) return `diverged${input.drift}: ${input.divergence.message}`
  if (input.outcome === 'stopped')
    return `replayed ${input.replayed} of ${input.journaled} steps${input.drift}, stopped at until=${input.until ?? ''}; nothing diverged so far`
  if (input.outcome === 'live-edge')
    return `replayed all ${input.replayed} journaled steps${input.drift}; the run is ${input.state}, so the replay stops where it stands`
  return `replayed all ${input.replayed} steps${input.drift} without repeating an effect: same path, same inputs, same end`
}

/** The committed steps of a run in commit order (saga undos excluded): what a replay walks and a fork keeps a prefix of. */
export const journalOrder = (events: ReadonlyArray<EventRow>): ReadonlyArray<string> =>
  events.flatMap(entry =>
    entry.body._tag === 'Activity' && (entry.body.status === 'committed' || entry.body.status === 'skipped') && !entry.body.name.startsWith('compensate:')
      ? [entry.body.name]
      : [],
  )

interface ReplayState {
  /** Journaled steps answered so far. */
  position: number
  readonly replayed: Array<string>
  divergence: ReplayDivergence | undefined
  stop: 'stopped' | 'live-edge' | undefined
}

/**
 * `runs.replay`: drives the run's body on the current plugins with a scope that answers every step from the journal by
 * its key and writes nothing. Steps never run their effects (a missing step ends the replay), so model calls, tool
 * calls, approvals, waits and child runs are never repeated.
 */
export const replayRun = (deps: { readonly journal: Journal; readonly load: (runId: string) => Effect.Effect<RunRow, RunNotFound | JournalError> }) =>
  Effect.fn('runs replay')(function* (input: { readonly runId: string; readonly until?: number | undefined }) {
    const { journal } = deps
    const kernel = yield* Kernel
    const row = yield* deps.load(input.runId)
    const runId = row.run_id
    const view = RunLifecycle.read(row.snapshot)
    const events = yield* journal.runEvents(runId)
    const order = journalOrder(events)
    const results = new Map((yield* journal.activities(runId)).map(entry => [entry.name, entry.result]))
    const entries = yield* journal.records(runId)
    const records = new Map(entries.map(entry => [entry.name, entry.data]))
    const record = RunRecords.build({
      runId,
      kind: row.kind,
      threadId: row.thread_id,
      createdAt: row.created_at,
      input: row.input,
      pin: { identity: row.pin_identity, plugins: row.pin_plugins },
      entries,
    })
    const planDrift = yield* planDriftOf(row, record.plugins)
    const state: ReplayState = { position: 0, replayed: [], divergence: undefined, stop: undefined }
    /** One flag per journaled step: a replay answers each of them exactly once. */
    const answered = order.map(() => false)
    const halt = Effect.fail(new RunSuspended())
    const diverge = (divergence: Omit<ReplayDivergence, 'fields'> & { readonly fields?: ReadonlyArray<RecordDifference> }) =>
      Effect.suspend(() => {
        state.divergence = { ...divergence, fields: divergence.fields ?? [] }
        return halt
      })

    /** The journaled result of `name` when the journal still has that step; otherwise the replay ends here. */
    const consume = (name: string): Effect.Effect<string, RunSuspended> =>
      Effect.suspend(() => {
        if (state.divergence !== undefined || state.stop !== undefined) return halt
        if (input.until !== undefined && state.position >= input.until) {
          state.stop = 'stopped'
          return halt
        }
        // Steps are matched by the key each one names (`approval:alpha`, `step:beta`), not by the order the body asks
        // for them: two steps in one `Effect.all` commit in whatever order they finish, so commit order says nothing
        // about which step ran. Where the journal holds a key more than once, the repeats are answered oldest first.
        const at = order.findIndex((entry, index) => entry === name && !answered[index])
        if (at !== -1) {
          answered[at] = true
          state.position++
          state.replayed.push(name)
          return Effect.succeed(results.get(name) ?? '{}')
        }
        const next = order.findIndex((entry, index) => !answered[index])
        if (next === -1) {
          if (view.state !== 'completed') {
            state.stop = 'live-edge'
            return halt
          }
          return diverge({
            kind: 'past-end',
            position: state.position,
            activity: name,
            expected: null,
            message: `the replay asked for ${name} after the last journaled step (${order.length}), but the run completed there: the body now does more than it did`,
          })
        }
        const expected = order[next] ?? null
        return diverge({
          kind: 'activity',
          position: state.position,
          activity: name,
          expected,
          message: results.has(name)
            ? `step ${state.position + 1}: the replay asked for ${name} again, but the run committed it once: the body now repeats a step it ran`
            : `step ${state.position + 1}: the replay asked for ${name}, which the run never committed; the journal has ${expected} unanswered: the body took a different path (a different tool call or decision)`,
        })
      })

    const never = (what: string) => Effect.die(`runs.replay: ${what} is never reached in a replay`)
    let approvals = 0
    let waits = 0
    let children = 0
    const journaledDecision = (key: string) =>
      Effect.flatMap(consume(key), stored =>
        Effect.map(Effect.orDie(decodeStoredApproval(stored)), envelope =>
          'decision' in envelope ? envelope.decision : { _tag: 'Approved' as const, by: envelope.value },
        ),
      )
    const scope: RunScopeShape = {
      runId,
      // A replay drives nothing, so it holds no claim: a fence on it never holds.
      epoch: 0,
      mode: 'replay',
      recording: false,
      progress: () => Effect.void,
      lookup: name => Effect.map(consume(name), Option.some),
      boundary: Effect.void,
      stopRequested: Effect.never,
      takenOver: Effect.succeed(false),
      started: () => never('starting an activity'),
      failed: () => never('failing an activity'),
      commit: () => never('committing an activity'),
      registerCompensation: () => Effect.void,
      pendingSkip: () => Effect.succeedNone,
      settleSkip: () => never('settling a skip'),
      nextApprovalKey: Effect.sync(() => `approval:${++approvals}`),
      approval: key => journaledDecision(key),
      liveApproval: key => journaledDecision(key),
      nextWaitKey: Effect.sync(() => `wait:${++waits}`),
      wait: key => Effect.flatMap(consume(key), stored => Effect.map(Effect.orDie(decodeWaitOutcome(stored)), envelope => envelope.value)),
      nextChildKey: Effect.sync(() => `child:${++children}`),
      child: () => never('driving a child run'),
      awaitChild: () => never('waiting for a child run'),
      compensateChild: () => Effect.void,
      record: () => Effect.void,
      runsOn: () => Effect.void,
      verify: (name, now) => {
        const recorded = records.get(name)
        // A step recorded with records off has nothing to compare: its journaled result still replays.
        if (recorded === undefined || state.divergence !== undefined) return Effect.void
        const fields = RunRecords.compareInputs(name, recorded, now)
        if (fields.length === 0) return Effect.void
        return diverge({
          kind: 'inputs',
          position: Math.max(0, state.position - 1),
          activity: name,
          expected: name,
          fields,
          message: `${name}: ${fields.map(field => field.explanation).join('; ')}`,
        })
      },
    }

    const exit = yield* kernel.invoke(runsBody, { runId, kind: row.kind, input: row.input }).pipe(Effect.provideService(CurrentRunScope, scope), Effect.exit)

    if (state.divergence === undefined && state.stop === undefined) {
      if (exit._tag === 'Success') {
        if (state.position < order.length)
          state.divergence = {
            kind: 'unvisited',
            position: state.position,
            activity: null,
            expected: order[state.position] ?? null,
            fields: [],
            message: `the replay finished after ${state.position} of ${order.length} journaled steps; the run went on to ${order[state.position] ?? ''}`,
          }
        else if (view.state === 'completed' && fingerprint(exit.value) !== fingerprint(row.output))
          state.divergence = {
            kind: 'outcome',
            position: state.position,
            activity: null,
            expected: null,
            fields: [],
            message: 'the replay completed with a different output than the run',
          }
        else if (view.state !== 'completed')
          state.divergence = {
            kind: 'outcome',
            position: state.position,
            activity: null,
            expected: null,
            fields: [],
            message: `the replay completed, but the run is ${view.state}${view.reason === null ? '' : `: ${view.reason}`}`,
          }
      } else {
        const reason = describe(Cause.squash(exit.cause))
        // A failed run fails again where it stopped: that is the same end, not a divergence.
        if (view.state !== 'failed' || view.reason === null || !reason.includes(view.reason))
          state.divergence = {
            kind: 'outcome',
            position: state.position,
            activity: null,
            expected: order[state.position] ?? null,
            fields: [],
            message: `the replay failed where the run ${view.state === 'failed' ? `failed differently (${view.reason ?? 'no reason'})` : `did not (it is ${view.state})`}: ${reason}`,
          }
      }
    }
    const outcome: ReplayReport['outcome'] = state.divergence !== undefined ? 'diverged' : (state.stop ?? 'identical')
    const drift =
      planDrift === null
        ? ''
        : ` on drifted plugins (${[...planDrift.changed, ...planDrift.added.map(id => `+${id}`), ...planDrift.removed.map(id => `-${id}`)].join(', ') || 'plan identity changed'})`
    const message = summarize({
      divergence: state.divergence,
      outcome,
      drift,
      replayed: state.replayed.length,
      journaled: order.length,
      until: input.until,
      state: view.state,
    })
    const report: ReplayReport = {
      runId,
      kind: row.kind,
      state: view.state,
      outcome,
      replayed: state.replayed,
      journaled: order.length,
      planDrift,
      divergence: state.divergence ?? null,
      message,
    }
    return report
  })
