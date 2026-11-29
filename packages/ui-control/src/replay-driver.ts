import { Effect, FileSystem, Path, Schema } from 'effect'
import { decodeUiCommandRecord, UiCommandRecord } from './command-log.ts'

/**
 * The file-backed half of a replay: `records()` out to a JSONL file, and that file back in as the records a fresh
 * controller is driven with. One record per line, in `seq` order, so a log is a diffable artifact a person can read, a
 * test can commit and two runs can compare line by line.
 *
 * The file is decoded through `UiCommandRecord` rather than trusted: a log a process did not write cannot smuggle a
 * composer's text or a token into a replay, and a spoilt line is reported with its number and the next step.
 */

/** What made a log unreadable or unwritable. Every case says the line and the edit that resolves it. */
export class ReplayLogFailure extends Schema.TaggedError<ReplayLogFailure>()('ReplayLogFailure', {
  location: Schema.String,
  reason: Schema.Literals(['unreadable', 'unwritable', 'malformed', 'out-of-order']),
  /** The 1-based line the failure is on; `null` when the file as a whole could not be read or written. */
  line: Schema.NullOr(Schema.Int),
  message: Schema.String,
  hint: Schema.String,
}) {}

const malformed = (location: string, line: number, message: string, hint: string) =>
  new ReplayLogFailure({ location, reason: 'malformed', line, message, hint })

const recordHint = 'A log holds what `writeLog` wrote: one `UiCommandRecord` per line, numbered from 0, in the order the calls happened.'

/** The record as the contract encodes it, so a log written here reads back in another process, language or machine. */
const encodeRecord = Schema.encodeSync(UiCommandRecord)

/**
 * Write a controller's log to `file` as JSONL, one `UiCommandRecord` per line, creating the directory it lands in. Nothing
 * else goes in the file: a replay of it is the same commands, with the same input, from the same caller.
 */
export const writeLog = (
  file: string,
  records: ReadonlyArray<UiCommandRecord>,
): Effect.Effect<{ readonly path: string; readonly records: number }, ReplayLogFailure, FileSystem.FileSystem | Path.Path> =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const lines = records.map(record => JSON.stringify(encodeRecord(record)))
    yield* fs.makeDirectory(path.dirname(file), { recursive: true })
    yield* fs.writeFileString(file, lines.length === 0 ? '' : `${lines.join('\n')}\n`)
    return { path: file, records: records.length }
  }).pipe(
    Effect.catchTag(
      'PlatformError',
      error =>
        new ReplayLogFailure({
          location: file,
          reason: 'unwritable',
          line: null,
          message: `could not write the replay log ${file}: ${error.message}`,
          hint: 'Write the log somewhere the process may create files, or point the replay at a directory that exists.',
        }),
    ),
  )

/**
 * Read a log `writeLog` wrote (or a person edited) back into records. Every line decodes through `UiCommandRecord`, which
 * refuses a key the contract does not name, and the records must be numbered from 0 in order: a log with a gap is not one
 * a replay can follow, so it fails with the line instead of replaying a shorter run.
 */
export const readLog = (file: string): Effect.Effect<ReadonlyArray<UiCommandRecord>, ReplayLogFailure, FileSystem.FileSystem> =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const text = yield* fs.readFileString(file).pipe(
      Effect.catchTag(
        'PlatformError',
        error =>
          new ReplayLogFailure({
            location: file,
            reason: 'unreadable',
            line: null,
            message: `could not read the replay log ${file}: ${error.message}`,
            hint: 'Write the log first with `writeLog`, and point the replay at the file it wrote.',
          }),
      ),
    )
    const records: Array<UiCommandRecord> = []
    for (const [index, raw] of text.split('\n').entries()) {
      if (raw.trim() === '') continue
      const parsed = yield* Effect.try({
        try: () => JSON.parse(raw) as unknown,
        catch: () => malformed(file, index + 1, `line ${index + 1} is not JSON`, recordHint),
      })
      const record = yield* decodeUiCommandRecord(parsed).pipe(
        Effect.mapError(error => malformed(file, index + 1, `line ${index + 1} is not a UI command record: ${error.message}`, recordHint)),
      )
      if (record.seq !== records.length)
        yield* new ReplayLogFailure({
          location: file,
          reason: 'out-of-order',
          line: index + 1,
          message: `line ${index + 1} says seq ${record.seq} after ${records.length} records`,
          hint: `Number every record from 0 in the order the calls happened, or rewrite the file with \`writeLog\`.`,
        })
      records.push(record)
    }
    return records
  })
