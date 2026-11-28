import { Effect, type Schema } from 'effect'
import { fingerprint, toolFingerprints } from './fingerprint.ts'
import { RunScope } from './run-scope.ts'

/**
 * Stores what the step `name` depended on (prompt hash, tool definitions, model, workspace revision) in the run record,
 * when recording is on and the run drives forward. Call it inside the activity's effect, with the activity's name, so
 * a replay's `replayCheck` compares against it.
 */
const record = (name: string, data: typeof Schema.Json.Type): Effect.Effect<void, never, RunScope> =>
  Effect.flatMap(Effect.service(RunScope), scope => (scope.recording && scope.mode === 'forward' ? scope.record(name, data) : Effect.void))

/** Whether recording is on for this drive: skip computing what `record` would store when it is not. */
const recording: Effect.Effect<boolean, never, RunScope> = Effect.map(Effect.service(RunScope), scope => scope.recording && scope.mode === 'forward')

/**
 * Runs a side effect a body performs outside any activity (an event for live watchers, a bookkeeping write) except
 * during `runs.replay`, which must never repeat effects. Prefer an activity; use this for effects that need no journal.
 */
const outsideReplay = <A, E, R>(effect: Effect.Effect<A, E, R>): Effect.Effect<void, E, R | RunScope> =>
  Effect.flatMap(Effect.service(RunScope), scope => (scope.mode === 'replay' ? Effect.void : Effect.asVoid(effect)))

/** Run records and replay, for run bodies: what a step depended on, and effects a replay must not repeat. */
export class StepRecords {
  static readonly record = record
  static readonly recording = recording
  static readonly outsideReplay = outsideReplay
  /** A 64-bit content address of a JSON-like value, for prompts and tool definitions. */
  static readonly fingerprint = fingerprint
  /** The hashes of the tool definitions a step sent, built once per definition rather than once per step. */
  static readonly toolFingerprints = toolFingerprints
}
