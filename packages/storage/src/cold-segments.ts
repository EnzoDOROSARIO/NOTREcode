// oxlint-disable-next-line no-restricted-imports -- zstd: the Web `CompressionStream` has no zstd format, while Node and Bun both ship it in zlib; segments are local files, never written in a worker.
import { constants, zstdCompress, zstdDecompress } from 'node:zlib'
import { Effect, FileSystem, Path, Random, Schema } from 'effect'

/** A segment that does not read back as written: missing, truncated, or not the rows its ledger row describes. */
// audit-justified error-hint: `message` names the segment file and what differs from its ledger row; no command repairs a damaged segment
class ColdSegmentInvalid extends Schema.TaggedError<ColdSegmentInvalid>()('ColdSegmentInvalid', {
  file: Schema.String,
  message: Schema.String,
}) {}

/** One written segment, as its owner records it in its ledger: enough to find it and to prove it later. */
interface ColdSegment {
  readonly file: string
  readonly rows: number
  readonly sha256: string
  readonly bytes: number
}

const compressionLevel = 12

/** The packing runs beside the event loop: at this level a segment of some megabytes takes long enough to hold up every request. */
const packed = (text: string) =>
  Effect.callback<Uint8Array, Error>(resume => {
    zstdCompress(text, { params: { [constants.ZSTD_c_compressionLevel]: compressionLevel } }, (error, bytes) =>
      resume(error === null ? Effect.succeed(bytes) : Effect.fail(error)),
    )
  })

const unpacked = (bytes: Uint8Array) =>
  Effect.callback<Uint8Array<ArrayBuffer>, Error>(resume => {
    zstdDecompress(bytes, (error, text) =>
      resume(error === null ? Effect.succeed(new Uint8Array(text.buffer, text.byteOffset, text.byteLength)) : Effect.fail(error)),
    )
  })

const digest = (bytes: Uint8Array<ArrayBuffer>) =>
  Effect.map(
    Effect.promise(() => crypto.subtle.digest('SHA-256', bytes)),
    hash => Array.from(new Uint8Array(hash), byte => byte.toString(16).padStart(2, '0')).join(''),
  )

const invalid = (file: string, message: string) => new ColdSegmentInvalid({ file, message })

type SegmentRead = Pick<ColdSegment, 'file' | 'rows' | 'sha256'>

/** The bytes of a segment, unpacked and hashed off the main thread; refused when the checksum differs from its ledger row. */
const checkedBytes = Effect.fnUntraced(function* (segment: SegmentRead) {
  const fs = yield* FileSystem.FileSystem
  const compressed = yield* fs.readFile(segment.file).pipe(Effect.mapError(error => invalid(segment.file, error.message)))
  const bytes = yield* unpacked(compressed).pipe(Effect.mapError(error => invalid(segment.file, `not a zstd segment: ${String(error)}`)))
  if ((yield* digest(bytes)) !== segment.sha256) return yield* invalid(segment.file, 'checksum differs from the ledger')

  return bytes
})
const wrongRows = (segment: SegmentRead, rows: number) => invalid(segment.file, `${rows} rows, the ledger says ${segment.rows}`)

/** Reads a segment back and returns its lines, refusing one whose checksum or row count differs from its ledger row. */
export const readColdSegment = Effect.fn('cold segment read')(function* (segment: SegmentRead) {
  const text = new TextDecoder().decode(yield* checkedBytes(segment))
  const lines = text === '' ? [] : text.slice(0, -1).split('\n')
  if (lines.length !== segment.rows) return yield* wrongRows(segment, lines.length)

  return lines
})

const newline = 10

/**
 * The same read for a caller that must not hold the server: the lines stay bytes, cut into parts of at most `linesPerPart`,
 * and each part becomes text only when it is asked for. A day of 30,000 lines is 20 MB of text.
 */
export const readColdSegmentParts = Effect.fn('cold segment read in parts')(function* (segment: SegmentRead & { readonly linesPerPart: number }) {
  const bytes = yield* checkedBytes(segment)
  const parts: Array<() => ReadonlyArray<string>> = []
  let rows = 0
  let start = 0
  for (let end = bytes.indexOf(newline); end !== -1; end = bytes.indexOf(newline, end + 1)) {
    rows += 1
    if (rows % segment.linesPerPart !== 0 && end !== bytes.length - 1) continue
    const part = bytes.subarray(start, end)
    parts.push(() => new TextDecoder().decode(part).split('\n'))
    start = end + 1
  }
  if (rows !== segment.rows) return yield* wrongRows(segment, rows)

  return parts
})

/**
 * Writes `lines` (one JSON row each) as a zstd segment under `directory`, named `<name>-<sha>.jsonl.zst` so the same rows
 * always land in the same file. The bytes are fsynced before the rename and the directory after it, then the segment is
 * read back and checked: a caller deletes the archived rows only after this succeeds.
 */
export const writeColdSegment = Effect.fn('cold segment write')(function* (options: {
  readonly directory: string
  readonly name: string
  readonly lines: ReadonlyArray<string>
}) {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const text = options.lines.map(line => `${line}\n`).join('')
  const sha256 = yield* digest(new TextEncoder().encode(text))
  const file = path.join(options.directory, `${options.name}-${sha256.slice(0, 16)}.jsonl.zst`)
  // Two passes over the same rows stage side by side; the rename of either leaves the same file.
  const staged = `${file}.${yield* Random.nextIntBetween(0, 2 ** 31)}.partial`
  const unwritten = (error: { readonly message: string }) => invalid(file, `could not write: ${error.message}`)
  const compressed = yield* packed(text).pipe(Effect.mapError(unwritten))
  yield* fs.makeDirectory(options.directory, { recursive: true }).pipe(Effect.mapError(unwritten))
  yield* Effect.scoped(
    Effect.gen(function* () {
      const handle = yield* fs.open(staged, { flag: 'w', mode: 0o600 })
      yield* handle.writeAll(compressed)
      yield* handle.sync
    }),
  ).pipe(Effect.mapError(unwritten))
  yield* fs.rename(staged, file).pipe(Effect.mapError(unwritten))
  yield* Effect.scoped(Effect.flatMap(fs.open(options.directory, { flag: 'r' }), handle => handle.sync)).pipe(Effect.mapError(unwritten))
  const segment: ColdSegment = { file, rows: options.lines.length, sha256, bytes: compressed.byteLength }
  yield* readColdSegment(segment)

  return segment
})
