import { Effect, Schema } from 'effect'
import { replayFormatVersion, ReplayFooter, ReplayLine, ReplayManifest, type ReplayRecord, recordsOf } from './records.ts'

/**
 * The canonical NDJSON codec: one JSON object per line, keys in the order the encoder emits, no whitespace. Two runs of
 * the same records produce the same bytes, so a fixture's digest means something. Reading is strict: the first line is
 * the manifest, the last is the footer, sequence numbers are contiguous from 0, and anything else fails with a typed
 * error naming the line -- an archive is data, and a truncated or reordered one must never be silently half-played.
 */

export class ReplayMalformed extends Schema.TaggedError<ReplayMalformed>()('ReplayMalformed', {
  line: Schema.Int,
  reason: Schema.String,
  hint: Schema.String,
}) {}

export class ReplayUnsupported extends Schema.TaggedError<ReplayUnsupported>()('ReplayUnsupported', {
  field: Schema.String,
  value: Schema.String,
  hint: Schema.String,
}) {}

const encodeLine = Schema.encodeSync(ReplayLine)

/** One validated line as JSON, without its newline: a writer adds the terminator, a test can build a file by hand. */
export const encodeReplayLine = (line: ReplayLine): string => JSON.stringify(encodeLine(line))

/** The three line kinds, for a writer that holds one at a time. */
export const encodeReplayManifest = (manifest: ReplayManifest): string => encodeReplayLine(manifest)
export const encodeReplayRecord = (record: ReplayRecord): string => encodeReplayLine(record)
export const encodeReplayFooter = (footer: ReplayFooter): string => encodeReplayLine(footer)

/** The archive as NDJSON, for a reader, a fixture or a digest. */
export const encodeArchive = (archive: ReadonlyArray<ReplayLine>): string => `${archive.map(encodeReplayLine).join('\n')}\n`

const malformed = (line: number, reason: string) =>
  new ReplayMalformed({
    line,
    reason,
    hint: `Line ${line + 1} of the recording is not a .maoreplay v1 line: re-export it from the recording session, or pick another file.`,
  })

/** A line object before it is decoded, so version fields can be refused before a literal rejects them. */
const isJsonObject = (value: unknown): value is Readonly<Record<string, unknown>> => typeof value === 'object' && value !== null && !Array.isArray(value)

const versionOf = (raw: unknown, field: 'formatVersion' | 'recordVersion') => (isJsonObject(raw) ? raw[field] : undefined)

const unsupportedMajor = (value: unknown) =>
  new ReplayUnsupported({
    field: 'formatVersion',
    value: JSON.stringify(value) ?? 'missing',
    hint: 'This .maoreplay was written by another major version: open it with the app version that recorded it, or re-record it.',
  })

const unsupportedRecordVersion = (value: unknown) =>
  new ReplayUnsupported({
    field: 'recordVersion',
    value: JSON.stringify(value) ?? 'missing',
    hint: 'This .maoreplay uses a newer record schema: update the app that plays it, then try again.',
  })

const emptyArchive = () =>
  new ReplayMalformed({
    line: 0,
    reason: 'the recording has no lines',
    hint: 'The file holds no replay: record a session and export it, then open the exported file.',
  })

const missingFooter = () =>
  new ReplayMalformed({
    line: 1,
    reason: 'the recording has no footer, so it was truncated or never finished',
    hint: 'Re-export the recording after stopping it, or treat this file as an incomplete capture and re-record.',
  })

const decodeLine = Schema.decodeUnknownEffect(ReplayLine)

const parseLine = (text: string, line: number) =>
  Effect.try({
    try: () => JSON.parse(text) as unknown,
    catch: () => malformed(line, 'the line is not JSON'),
  })

const decodeLineAt = (text: string, line: number) =>
  parseLine(text, line).pipe(
    Effect.flatMap(raw => decodeLine(raw).pipe(Effect.mapError(() => malformed(line, 'the line does not match the v1 record schema')))),
  )

/** The lines an archive must have, in order: one manifest first, one footer last, nothing but records between. */
const archiveShape = (archive: ReadonlyArray<ReplayLine>) =>
  Effect.gen(function* () {
    const [first] = archive
    const last = archive[archive.length - 1]
    if (first === undefined) return yield* emptyArchive()
    if (first.kind !== 'manifest') return yield* malformed(0, 'the first line is not a manifest')
    if (last === undefined || last.kind !== 'footer') return yield* missingFooter()
    const duplicate = archive.findIndex((line, index) => index > 0 && line.kind === 'manifest')
    if (duplicate > 0) return yield* malformed(duplicate, 'a second manifest line appears before the end')
    const strayFooter = archive.findIndex((line, index) => index < archive.length - 1 && line.kind === 'footer')
    if (strayFooter > 0) return yield* malformed(strayFooter, 'a footer appears before the last line')
    return { first, last }
  })

const contiguousSequences = (records: ReadonlyArray<ReplayRecord>) =>
  Effect.gen(function* () {
    for (const [index, record] of records.entries()) {
      if (record.seq === index) continue
      return yield* malformed(index + 1, `record ${index} carries seq ${record.seq}: sequences must start at 0 and stay contiguous`)
    }
    return records
  })

/** Versions are checked on the raw manifest, before the literal decoder would report them as a schema mismatch. */
const supportedVersions = (firstRaw: unknown) =>
  Effect.gen(function* () {
    const major = versionOf(firstRaw, 'formatVersion')
    if (major !== replayFormatVersion) return yield* unsupportedMajor(major)
    const records = versionOf(firstRaw, 'recordVersion')
    if (records !== 1) return yield* unsupportedRecordVersion(records)
  })

/**
 * Reads an archive from NDJSON text. Fails with `ReplayUnsupported` for a major or record version this build does not
 * implement, and `ReplayMalformed` for anything that is not a whole, ordered, contiguous v1 archive.
 */
export const decodeArchive = (source: string): Effect.Effect<ReadonlyArray<ReplayLine>, ReplayUnsupported | ReplayMalformed> =>
  Effect.gen(function* () {
    // A trailing newline terminates the last line; an empty line anywhere else is a hole in the file.
    const lines = source.endsWith('\n') ? source.slice(0, -1).split('\n') : source.split('\n')
    if (lines.length === 1 && lines[0] === '') return yield* emptyArchive()
    const firstRaw = yield* parseLine(lines[0] ?? '', 0)
    if (!isJsonObject(firstRaw) || firstRaw.kind !== 'manifest') return yield* malformed(0, 'the first line is not a manifest')
    yield* supportedVersions(firstRaw)
    const archive = yield* Effect.forEach(lines, (text, line) => decodeLineAt(text, line))
    yield* archiveShape(archive)
    yield* contiguousSequences(recordsOf(archive))
    return archive
  })
