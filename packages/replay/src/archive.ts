import { Data, Effect, Schema } from 'effect'
import { sha256Hex } from '@maocode/transport/sha256'
import { decodeArchive, encodeArchive, encodeReplayFooter, encodeReplayLine, ReplayMalformed } from './codec.ts'
import { type ReplayFooter, ReplayLine, type ReplayManifest, type ReplayRecord } from './records.ts'
import { type CaptureGap, declaredProjectors, type ReplayProjectors } from './scrub.ts'

/**
 * A capture is bounded before it is written: a byte ceiling, a record ceiling, a per-record ceiling and a session
 * duration, each checked on the way in so a runaway session stops at a deterministic point instead of filling a disk.
 * The writer holds lines in memory and produces one archive; where it lands (a 0600 temp file renamed after the footer,
 * by a product surface) is not this package's decision, so a headless test proves the bytes without a filesystem.
 */

export const replayLimits = {
  maxBytes: 10 * 1024 * 1024,
  maxRecords: 100_000,
  maxRecordBytes: 64 * 1024,
  maxSessionMillis: 15 * 60 * 1000,
} as const

export interface ReplayLimits {
  readonly maxBytes: number
  readonly maxRecords: number
  readonly maxRecordBytes: number
  readonly maxSessionMillis: number
}

export class ReplayLimitExceeded extends Data.TaggedError('ReplayLimitExceeded')<{
  readonly limit: 'bytes' | 'records' | 'recordBytes' | 'duration'
  readonly detail: string
}> {}

export class ReplayWriteFailed extends Data.TaggedError('ReplayWriteFailed')<{ readonly message: string }> {}

/** A whole capture, as a reader sees it: the manifest, the records in order, what was lost, and the footer. */
export interface ReplayStream {
  readonly manifest: ReplayManifest
  readonly records: ReadonlyArray<ReplayRecord>
  readonly gaps: ReadonlyArray<CaptureGap>
  readonly footer: ReplayFooter
}

/** A capture's own definition: the manifest it will write and the projector registry it may record through. */
export interface CaptureDefinition {
  readonly manifest: ReplayManifest
  readonly projectors: ReplayProjectors
  /** A gap the caller found before the first record: a surface that could not project its own input. */
  readonly gaps?: ReadonlyArray<CaptureGap>
}

export type CaptureOutcome =
  | { readonly kind: 'written'; readonly stream: ReplayStream; readonly bytes: string }
  | { readonly kind: 'refused'; readonly error: ReplayLimitExceeded | ReplayWriteFailed }

interface CaptureState {
  records: ReadonlyArray<ReplayRecord>
  bytes: number
  gaps: ReadonlyArray<CaptureGap>
}

const encoder = new TextEncoder()

// A written line costs its JSON plus the NDJSON terminator.
const lineBytes = (line: ReplayLine): number => encoder.encode(`${encodeReplayLine(line)}\n`).length

const reasonOf = (gaps: ReadonlyArray<CaptureGap>): string => {
  const [first] = gaps
  return first === undefined ? 'incomplete' : `${gaps.length} lost field(s), first ${first.operation}.${first.field}: ${first.reason}`
}

/** The footer of a finished capture: `complete` only when nothing was lost, and a SHA-256 over the lines before it. */
export const finishStream = (options: {
  readonly manifest: ReplayManifest
  readonly records: ReadonlyArray<ReplayRecord>
  readonly gaps: ReadonlyArray<CaptureGap>
  readonly durationMillis?: number
  readonly limits?: ReplayLimits
}): Effect.Effect<CaptureOutcome> =>
  Effect.gen(function* () {
    const limits = options.limits ?? replayLimits
    const duration = options.durationMillis ?? 0
    if (duration > limits.maxSessionMillis)
      return { kind: 'refused', error: new ReplayLimitExceeded({ limit: 'duration', detail: `the session ran ${duration} ms, over ${limits.maxSessionMillis}` }) }
    const body = encodeArchive([options.manifest, ...options.records])
    const digest = yield* sha256Hex(body, globalThis.crypto?.subtle)
    const status = options.gaps.length === 0 ? 'complete' : 'incomplete'
    const footer: ReplayFooter = {
      kind: 'footer',
      status,
      ...(options.gaps.length === 0 ? {} : { reason: reasonOf(options.gaps) }),
      seq: options.records.length,
      digest,
    }
    return {
      kind: 'written',
      stream: { manifest: options.manifest, records: options.records, gaps: options.gaps, footer },
      bytes: `${body}${encodeReplayFooter(footer)}`,
    }
  })

export interface Capture {
  readonly manifest: ReplayManifest
  /** Appends a record, refusing the one that would cross a ceiling. */
  readonly write: (record: ReplayRecord) => Effect.Effect<void, ReplayLimitExceeded>
  /** Notes a loss that makes the capture incomplete. */
  readonly gap: (found: CaptureGap) => Effect.Effect<void>
  readonly records: Effect.Effect<ReadonlyArray<ReplayRecord>>
  readonly gaps: Effect.Effect<ReadonlyArray<CaptureGap>>
  readonly finish: (options?: { readonly durationMillis?: number }) => Effect.Effect<CaptureOutcome>
}

/**
 * Starts a capture. The manifest it writes lists the projector registry's operations, so a reader can tell which
 * operations the capture could record; a gap never aborts a capture, it makes the footer say `incomplete` (rule 4:
 * visible loss, never a silent success).
 */
export const startCapture = (definition: CaptureDefinition, limits: ReplayLimits = replayLimits): Effect.Effect<Capture, ReplayWriteFailed> =>
  Effect.gen(function* () {
    const manifest: ReplayManifest = {
      ...definition.manifest,
      capturePolicy: { ...definition.manifest.capturePolicy, projectors: [...declaredProjectors(definition.projectors)] },
    }
    const manifestBytes = yield* Effect.try({
      try: () => lineBytes(manifest),
      catch: () => new ReplayWriteFailed({ message: 'the manifest could not be encoded: its policy holds a value that is not JSON' }),
    })
    const state: CaptureState = { records: [], bytes: manifestBytes, gaps: [...(definition.gaps ?? [])] }
    return {
      manifest,
      write: (record: ReplayRecord) =>
        Effect.gen(function* () {
          const bytes = lineBytes(record)
          if (bytes > limits.maxRecordBytes)
            return yield* new ReplayLimitExceeded({ limit: 'recordBytes', detail: `record ${record.seq} is ${bytes} bytes, over ${limits.maxRecordBytes}` })
          if (state.records.length >= limits.maxRecords)
            return yield* new ReplayLimitExceeded({ limit: 'records', detail: `record ${record.seq} would be ${state.records.length + 1}, over ${limits.maxRecords}` })
          if (state.bytes + bytes > limits.maxBytes)
            return yield* new ReplayLimitExceeded({ limit: 'bytes', detail: `record ${record.seq} would end at ${state.bytes + bytes} bytes, over ${limits.maxBytes}` })
          state.records = [...state.records, record]
          state.bytes += bytes
        }),
      gap: found =>
        Effect.sync(() => {
          state.gaps = [...state.gaps, found]
        }),
      records: Effect.sync(() => state.records),
      gaps: Effect.sync(() => state.gaps),
      finish: options => finishStream({ manifest, records: state.records, gaps: state.gaps, limits, ...(options ?? {}) }),
    }
  })

/** The prefix a crashed capture leaves behind: no footer, so a reader treats it as incomplete, never as a real archive. */
export interface RecoveredCapture {
  readonly manifest: ReplayManifest
  readonly records: ReadonlyArray<ReplayRecord>
  readonly lastOffsetNanos: number
}

export type RecoveryOutcome = { readonly kind: 'recovered'; readonly capture: RecoveredCapture } | { readonly kind: 'unrecoverable'; readonly error: ReplayMalformed }

const unrecoverable = (reason: string): RecoveryOutcome => ({
  kind: 'unrecoverable',
  error: new ReplayMalformed({
    line: 0,
    reason,
    hint: 'Nothing replayable was written before the crash: start the recording again, and check the export when it stops.',
  }),
})

/**
 * Reads a truncated write back: the manifest and the whole records, dropping the half line a crash left at the end.
 * A file whose manifest is not v1 is unrecoverable, not "empty": doubt is a blocker here (rule 10).
 */
export const recoverArchive = (source: string): Effect.Effect<RecoveryOutcome> =>
  Effect.gen(function* () {
    // The last element is the empty string after a final newline, or the partial line a crash cut short.
    const whole = source
      .split('\n')
      .slice(0, -1)
      .filter(line => line.trim() !== '')
    if (whole.length === 0) return unrecoverable('the file holds no complete line')
    // A synthetic truncated footer lets the one strict decoder read the prefix; its own checks still apply.
    const archive = yield* decodeArchive(`${whole.join('\n')}\n${encodeReplayFooter({ kind: 'footer', status: 'truncated', reason: 'the capture stopped before its footer', seq: 0, digest: '' })}`).pipe(
      Effect.mapError(error => unrecoverable(error._tag === 'ReplayMalformed' ? error.reason : `${error.field} is not supported`)),
      Effect.result,
    )
    if (archive._tag === 'Failure') return archive.failure
    const [manifest, ...rest] = archive.success
    if (manifest?.kind !== 'manifest') return unrecoverable('the first line is not a .maoreplay v1 manifest')
    const records = rest.filter(isReplayRecord)
    if (records.length !== rest.length) return unrecoverable('a manifest or footer line appears among the records')
    const last = records[records.length - 1]
    return { kind: 'recovered', capture: { manifest, records, lastOffsetNanos: last?.offsetNanos ?? 0 } }
  })

/** A decoded line that belongs to the sequenced records. */
export const isReplayRecord = (line: ReplayLine): line is ReplayRecord => line.kind !== 'manifest' && line.kind !== 'footer'
