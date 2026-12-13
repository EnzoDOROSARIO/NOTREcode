import { Effect, FileSystem, Path, Schema } from 'effect'
import { HistoryEntry } from './contracts.ts'

/**
 * The change history of the settings (portability R13, owner 2026-12-07): every write remembers the value it replaced
 * in the file it wrote, who made it and how. One small JSON file next to the installation's data, newest last and capped
 * at `keep` entries (the retention bound), because one-shot `notre` commands are separate processes.
 */
const HistoryFile = Schema.Struct({ version: Schema.Literal(2), entries: Schema.Array(HistoryEntry) })

/** The retention bound: the newest entries this many deep are kept, older ones fall off as new ones arrive. */
const keep = 500

export interface ConfigHistoryShape {
  readonly append: (entry: HistoryEntry) => Effect.Effect<void>
  /** Every kept entry, oldest first: the file order, so two changes in one millisecond keep the order they were made in. */
  readonly list: Effect.Effect<ReadonlyArray<HistoryEntry>>
}

const file = Effect.fn('config history file')(function* (location: string) {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path

  const read = fs.readFileString(location).pipe(
    Effect.flatMap(Schema.decodeUnknownEffect(Schema.fromJsonString(HistoryFile))),
    Effect.map(document => document.entries),
    // A missing or hand-broken log only means no history; it never blocks a write.
    Effect.orElseSucceed((): ReadonlyArray<HistoryEntry> => []),
  )
  const write = (entries: ReadonlyArray<HistoryEntry>) =>
    fs.makeDirectory(path.dirname(location), { recursive: true }).pipe(
      Effect.andThen(fs.writeFileString(location, `${JSON.stringify({ version: 2, entries }, null, 2)}\n`)),
      Effect.catch(error => Effect.logWarning(`the config history ${location} could not be written: ${error.message}`)),
    )
  const shape: ConfigHistoryShape = {
    append: entry => Effect.flatMap(read, entries => write([...entries, entry].slice(-keep))),
    list: read,
  }
  return shape
})

export class ConfigHistory {
  static readonly file = file
  static readonly keep = keep
}
