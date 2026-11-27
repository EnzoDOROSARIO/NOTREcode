export { type Capture, type CaptureDefinition, type CaptureOutcome, finishStream, type RecoveredCapture, recoverArchive, type RecoveryOutcome, type ReplayLimits, type ReplayLimitExceeded, replayLimits, type ReplayStream, type ReplayWriteFailed, startCapture } from './archive.ts'
export { archiveDigest, isReplayRecord } from './archive.ts'
export { nanosPerMillis, type ReplayOutOfOrder, seededIds, virtualClock, type VirtualClock, type VirtualClockOptions, withVirtualTime } from './clock.ts'
export { decodeArchive, encodeArchive, encodeReplayFooter, encodeReplayLine, encodeReplayManifest, encodeReplayRecord, type ReplayMalformed, type ReplayUnsupported } from './codec.ts'
export {
  footerOf,
  identifier,
  manifestOf,
  recordsOf,
  ReplayFooter,
  replayFormatVersion,
  ReplayLine,
  ReplayManifest,
  ReplayRecord,
  replaySources,
  replaySurfaces,
  ReplaySource,
  ReplaySurface,
} from './records.ts'
export {
  capture,
  firstDifference,
  type ReplayConnection,
  type ReplayConnectionError,
  type ReplayConnectionInterface,
  type ReplayConnectionOptions,
  type ReplayDivergence,
  replayConnection,
  type ReplayExpectation,
  shapeOf,
} from './scheduler.ts'
export { type CaptureGap, declaredProjectors, type ProjectionOutcome, type Projector, project, redactedMarker, type ReplayProjectors, replayProjectors } from './scrub.ts'
