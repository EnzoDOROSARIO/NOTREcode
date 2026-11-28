import { Schema } from 'effect'
import { UiCaller, UiRefusalCode } from './command.ts'
import { UiRevision } from './snapshot.ts'

/**
 * The record a replay writes and a divergence check reads: one per call a controller saw, refusals included, in order. It
 * carries the command id, the decoded input and the revision on both sides of it, so a replay can drive the same command
 * again and prove the frame it reaches is the one that was recorded. Data only: no DOM node, no closure, no free text a
 * user typed.
 */

/** What came of one call. A refusal is recorded too: it is part of the run a replay must reproduce. */
export const UiCommandOutcome = Schema.Literals(['applied', 'refused'])
export type UiCommandOutcome = typeof UiCommandOutcome.Type

export const UiCommandRecord = Schema.Struct({
  /** Position in the log: 0 for the first call the controller saw, never reused. */
  seq: Schema.Int.pipe(Schema.check(Schema.isGreaterThanOrEqualTo(0))),
  id: Schema.String,
  caller: UiCaller,
  /**
   * The command's decoded input when it applied; the raw input a driver sent when it was refused, so a replay can show
   * what was wrongly offered. `null` when the driver sent nothing.
   */
  input: Schema.Json,
  outcome: UiCommandOutcome,
  /** Why a refused call did not run; absent on an applied one. */
  refused: Schema.optionalKey(UiRefusalCode),
  revisionBefore: UiRevision,
  revisionAfter: UiRevision,
})
export type UiCommandRecord = typeof UiCommandRecord.Type

/**
 * Decode a log a process did not write, refusing every key the contract does not name: a record holding a composer's text
 * or a token cannot become part of a replay.
 */
export const decodeUiCommandRecord = (input: unknown) => Schema.decodeUnknownEffect(UiCommandRecord, { onExcessProperty: 'error' })(input)
