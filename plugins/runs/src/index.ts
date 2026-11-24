import { invoke } from '@maocode/kernel'
import { runsRecover } from './contracts.ts'

export type { ApprovalDecision, ApprovalMode } from './approval.ts'
export {
  ActivityTimedOut,
  ChildRunFailed,
  CompensateOn,
  CompensationState,
  JournalError,
  PendingApproval,
  PendingWait,
  RecoveryReport,
  RunBodyFailed,
  RunDetail,
  RunEvent,
  RunEventBody,
  RunKindInfo,
  RunNotFound,
  RunPin,
  RunState,
  RunStateConflict,
  RunSummary,
  RunSuspended,
  RunTimeline,
  RunTreeEntry,
  runsApprove,
  runsChildren,
  runsCompensate,
  runsSkip,
  runsTimeline,
  SkipRejected,
  TimelineEntry,
  runsCancel,
  runsGet,
  runsKinds,
  runsList,
  runsPause,
  runsRecover,
  runsReject,
  runsResume,
  runsRetry,
  runsSignal,
  runsStart,
  runsWatch,
  SignalDelivery,
  StaleEpoch,
  UnknownRunKind,
  WaitOutcome,
} from './contracts.ts'
export { runKind } from './run-kind.ts'
export type { RunControl } from './run-control.ts'
export { runChild } from './children.ts'
export { activity, awaitApproval, RunScope, type ActivityEffect, type ActivityOptions, type AwaitApprovalOptions } from './run-scope.ts'
export { awaitEvent, awaitTimer, type AwaitOptions } from './waits.ts'
export { runsPlugin, type RunsOptions } from './runs-plugin.ts'

/** Call once at boot, forked: resumes every run a crash or restart left queued or running, and reports drifted ones. */
export const recoverRuns = (options: { readonly concurrency?: number } = {}) => invoke(runsRecover, options)
