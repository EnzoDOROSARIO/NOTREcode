import { Effect, FileSystem, Option, Path, Schema } from 'effect'
import { WriteScope } from './contracts.ts'

/**
 * The undo log of `config.set` / `config.unset` (portability R13): each write remembers the value it replaced in the
 * file it wrote, so `config.undo` puts back the last one. Kept as one small JSON file next to the installation's data,
 * newest last and capped, because one-shot `mao` commands are separate processes.
 */
export const HistoryEntry = Schema.Struct({
  key: Schema.String,
  scope: WriteScope,
  /** The written file, as the store names it: the entry undoes only while that file is still the target. */
  location: Schema.String,
  /** The value before the write; absent when the key was not set there. */
  before: Schema.optional(Schema.Json),
  /** The value the write left; absent for an unset. */
  after: Schema.optional(Schema.Json),
  /** The thread a thread-scoped write named. */
  thread: Schema.optional(Schema.String),
  at: Schema.Number,
})
export type HistoryEntry = typeof HistoryEntry.Type

const HistoryFile = Schema.Struct({ version: Schema.Literal(1), entries: Schema.Array(HistoryEntry) })

const keep = 100

export interface ConfigHistoryShape {
  readonly append: (entry: HistoryEntry) => Effect.Effect<void>
  /** Removes and returns the newest entry (of one scope when given). */
  readonly pop: (scope: WriteScope | undefined) => Effect.Effect<Option.Option<HistoryEntry>>
}

const file = Effect.fn('config history file')(function* (location: string) {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const read = fs.readFileString(location).pipe(
    Effect.flatMap(Schema.decodeUnknownEffect(Schema.fromJsonString(HistoryFile))),
    Effect.map(document => document.entries),
    // A missing or hand-broken log only means nothing to undo; it never blocks a write.
    Effect.orElseSucceed((): ReadonlyArray<HistoryEntry> => []),
  )
  const write = (entries: ReadonlyArray<HistoryEntry>) =>
    fs.makeDirectory(path.dirname(location), { recursive: true }).pipe(
      Effect.andThen(fs.writeFileString(location, `${JSON.stringify({ version: 1, entries }, null, 2)}\n`)),
      Effect.catch(error => Effect.logWarning(`the config undo log ${location} could not be written: ${error.message}`)),
    )
  const shape: ConfigHistoryShape = {
    append: entry => Effect.flatMap(read, entries => write([...entries, entry].slice(-keep))),
    pop: scope =>
      Effect.flatMap(read, entries => {
        const index = entries.findLastIndex(entry => scope === undefined || entry.scope === scope)
        const found = entries[index]
        if (found === undefined) return Effect.succeed(Option.none())
        return Effect.as(write(entries.filter((_, each) => each !== index)), Option.some(found))
      }),
  }
  return shape
})

export class ConfigHistory {
  static readonly file = file
}
