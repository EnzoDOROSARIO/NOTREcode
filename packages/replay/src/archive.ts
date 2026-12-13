import { Effect, Schema } from 'effect'
import { sha256Hex } from '@notrecode/transport/sha256'
import { Codec, ReplayMalformed } from './codec.ts'
import { type ReplayFooter, ReplayLine, type ReplayManifest, type ReplayRecord } from './records.ts'
import { type CaptureGap, type ReplayProjectors, Scrub } from './scrub.ts'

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

/** A capture's refusal crosses to the surface that shows it; a construction site may name a more precise next step. */
const hint = (text: string) => Schema.String.pipe(Schema.withConstructorDefault(Effect.succeed(text)))

/** A ceiling the capture stopped at, naming the record that would have crossed it. */
export class ReplayLimitExceeded extends Schema.TaggedError<ReplayLimitExceeded>()('ReplayLimitExceeded', {
  limit: Schema.Literals(['bytes', 'records', 'recordBytes', 'duration']),
  detail: Schema.String,
  hint: hint('Start a second recording, or raise the ceiling in `replay.*` that this one names.'),
}) {}

/** The manifest could not be encoded: a capture policy holds a value an archive cannot carry. */
export class ReplayWriteFailed extends Schema.TaggedError<ReplayWriteFailed>()('ReplayWriteFailed', {
  message: Schema.String,
  hint: hint('Check the capture policy the error names holds only JSON values, then start the recording again.'),
}) {}

/** A whole capture, as a reader sees it: the manifest, the records in order, what was lost, and the footer. */
interface ReplayStream {
  readonly manifest: ReplayManifest
  readonly records: ReadonlyArray<ReplayRecord>
  readonly gaps: ReadonlyArray<CaptureGap>
  readonly footer: ReplayFooter
}

/** A capture's own definition: the manifest it will write and the projector registry it may record through. */
interface CaptureDefinition {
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
const lineBytes = (line: ReplayLine): number => encoder.encode(`${Codec.encodeLine(line)}\n`).length

const reasonOf = (gaps: ReadonlyArray<CaptureGap>): string => {
  const [first] = gaps
  return first === undefined ? 'incomplete' : `${gaps.length} lost field(s), first ${first.operation}.${first.field}: ${first.reason}`
}

/** The footer of a finished capture: `complete` only when nothing was lost, and a SHA-256 over the lines before it. */
const finishStreamOf = (options: {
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
      return {
        kind: 'refused',
        error: new ReplayLimitExceeded({
          limit: 'duration',
          detail: `the session ran ${duration} ms, over ${limits.maxSessionMillis}`,
          hint: `Start a new recording: a capture lasts ${limits.maxSessionMillis} ms, and the next one replays from its own manifest.`,
        }),
      }
    const body = Codec.encodeArchive([options.manifest, ...options.records])
    const digest = yield* sha256Hex(body, globalThis.crypto?.subtle)

    const footerBase = { kind: 'footer' as const, seq: options.records.length, digest }
    const footer: ReplayFooter =
      options.gaps.length === 0 ? { ...footerBase, status: 'complete' } : { ...footerBase, status: 'incomplete', reason: reasonOf(options.gaps) }
    return {
      kind: 'written',
      stream: { manifest: options.manifest, records: options.records, gaps: options.gaps, footer },
      bytes: `${body}${Codec.encodeFooter(footer)}`,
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
      capturePolicy: { ...definition.manifest.capturePolicy, projectors: [...Scrub.declared(definition.projectors)] },
    }
    const manifestBytes = yield* Effect.try({
      try: () => lineBytes(manifest),
      catch: cause =>
        new ReplayWriteFailed({
          message: `the manifest could not be encoded (${String(cause)}): its capture policy holds a value that is not JSON`,
          hint: 'Fix the projector allowlist the recording was started with: every value it holds must be JSON, then start the recording again.',
        }),
    })

    const state: CaptureState = { records: [], bytes: manifestBytes, gaps: [...(definition.gaps ?? [])] }
    return {
      manifest,
      write: (record: ReplayRecord) =>
        Effect.gen(function* () {
          const bytes = lineBytes(record)
          if (bytes > limits.maxRecordBytes)
            return yield* new ReplayLimitExceeded({
              limit: 'recordBytes',
              detail: `record ${record.seq} is ${bytes} bytes, over ${limits.maxRecordBytes}`,
              hint: `Send the large value outside the captured call, or raise \`replay.maxRecordBytes\` above ${limits.maxRecordBytes}.`,
            })
          if (state.records.length >= limits.maxRecords)
            return yield* new ReplayLimitExceeded({
              limit: 'records',
              detail: `record ${record.seq} would be ${state.records.length + 1}, over ${limits.maxRecords}`,
              hint: `Start a second recording, or raise \`replay.maxRecords\` above ${limits.maxRecords}.`,
            })
          if (state.bytes + bytes > limits.maxBytes)
            return yield* new ReplayLimitExceeded({
              limit: 'bytes',
              detail: `record ${record.seq} would end at ${state.bytes + bytes} bytes, over ${limits.maxBytes}`,
              hint: `Start a second recording, or raise \`replay.maxBytes\` above ${limits.maxBytes}.`,
            })
          state.records = [...state.records, record]
          state.bytes += bytes
        }),
      gap: found =>
        Effect.sync(() => {
          state.gaps = [...state.gaps, found]
        }),
      records: Effect.sync(() => state.records),
      gaps: Effect.sync(() => state.gaps),
      finish: options =>
        finishStreamOf({
          manifest,
          records: state.records,
          gaps: state.gaps,
          limits,
          durationMillis: options?.durationMillis ?? 0,
        }),
    }
  })

/** The prefix a crashed capture leaves behind: no footer, so a reader treats it as incomplete, never as a real archive. */
interface RecoveredCapture {
  readonly manifest: ReplayManifest
  readonly records: ReadonlyArray<ReplayRecord>
  readonly lastOffsetNanos: number
}

type RecoveryOutcome = { readonly kind: 'recovered'; readonly capture: RecoveredCapture } | { readonly kind: 'unrecoverable'; readonly error: ReplayMalformed }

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
    // A file that ends in a newline is whole up to that point; one that does not lost its last line mid-write, and a
    // crash-truncated line must never be read as a record.
    const complete = source.endsWith('\n') ? source.slice(0, -1) : source.slice(0, source.lastIndexOf('\n') + 1)
    const whole = complete.split('\n').filter(line => line.trim() !== '')
    if (whole.length === 0) return unrecoverable('the file holds no complete line')
    // A synthetic truncated footer lets the one strict decoder read the prefix; its own checks still apply.
    const archive = yield* Codec.decodeArchive(
      `${whole.join('\n')}\n${Codec.encodeFooter({ kind: 'footer', status: 'truncated', reason: 'the capture stopped before its footer', seq: 0, digest: '' })}`,
    ).pipe(
      Effect.mapError(error => unrecoverable(error._tag === 'ReplayMalformed' ? error.reason : `${error.field} is not supported`)),
      Effect.result,
    )

    if (archive._tag === 'Failure') return archive.failure
    const [manifest, ...rest] = archive.success
    if (manifest?.kind !== 'manifest') return unrecoverable('the first line is not a .notrereplay v1 manifest')
    // The synthetic footer sits at the end: every line before it must be a record.
    const withoutFooter = rest.slice(0, -1)
    const records = withoutFooter.filter(isReplayRecordOf)
    if (records.length !== withoutFooter.length) return unrecoverable('a manifest or footer line appears among the records')
    const last = records[records.length - 1]
    return { kind: 'recovered', capture: { manifest, records, lastOffsetNanos: last?.offsetNanos ?? 0 } }
  })

/** A decoded line that belongs to the sequenced records. */
function isReplayRecordOf(line: ReplayLine): line is ReplayRecord {
  return line.kind !== 'manifest' && line.kind !== 'footer'
}
