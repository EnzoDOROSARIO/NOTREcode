import { Effect, FileSystem, Option, Path, Schema } from 'effect'
import * as Digest from 'effect/crypto/Digest'

export const EntryStatus = Schema.Literals(['active', 'good', 'rejected', 'reverted'])
export type EntryStatus = typeof EntryStatus.Type

/** One attempt to load a set of plugin files. `manifest` is the content address of the whole set. */
export const HistoryEntry = Schema.Struct({
  id: Schema.Number,
  manifest: Schema.String,
  files: Schema.Record(Schema.String, Schema.String),
  at: Schema.Number,
  status: EntryStatus,
  reason: Schema.optional(Schema.String),
  generation: Schema.optional(Schema.Number),
})
export type HistoryEntry = typeof HistoryEntry.Type

const HistoryFile = Schema.fromJsonString(Schema.Array(HistoryEntry))

export interface Snapshot {
  readonly manifest: string
  /** file name → content hash */
  readonly files: Readonly<Record<string, string>>
}

/**
 * Content-addressed plugin history on disk: every distinct version of a plugin file is kept once as a blob, and every
 * load attempt is an entry. It survives restarts, so a version that worked yesterday can be restored today.
 */
export const makePluginHistory = (root: string) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const digest = yield* Digest.Digest
    const blobs = path.join(root, 'blobs')
    const historyPath = path.join(root, 'history.json')
    yield* fs.makeDirectory(blobs, { recursive: true })

    const encoder = new TextEncoder()
    const hash = (text: string) => digest.digestHex(Digest.sha256, encoder.encode(text))

    const read = Effect.gen(function* () {
      if (!(yield* fs.exists(historyPath))) return [] as ReadonlyArray<HistoryEntry>
      return yield* Schema.decodeUnknownEffect(HistoryFile)(yield* fs.readFileString(historyPath))
    })
    const write = (entries: ReadonlyArray<HistoryEntry>) =>
      Effect.flatMap(Schema.encodeEffect(HistoryFile)(entries), json =>
        Effect.andThen(fs.writeFileString(`${historyPath}.tmp`, json), fs.rename(`${historyPath}.tmp`, historyPath)),
      )

    /** Hashes and stores the current contents of `names` in `directory`. */
    const snapshot = (directory: string, names: ReadonlyArray<string>) =>
      Effect.gen(function* () {
        const contents = yield* Effect.forEach(names, name => Effect.map(fs.readFileString(path.join(directory, name)), text => ({ name, text })), {
          concurrency: 'unbounded',
        })
        const files: Record<string, string> = {}
        yield* Effect.forEach(
          contents,
          ({ name, text }) =>
            Effect.gen(function* () {
              const contentHash = yield* hash(text)
              files[name] = contentHash
              const blob = path.join(blobs, contentHash)
              if (!(yield* fs.exists(blob))) yield* fs.writeFileString(blob, text)
            }),
          { concurrency: 'unbounded', discard: true },
        )
        const manifest = yield* hash(
          Object.keys(files)
            .sort()
            .map(name => `${name}:${files[name]}`)
            .join('\n'),
        )
        return { manifest, files } satisfies Snapshot
      })

    /** Writes a snapshot's blobs back to `directory` and removes plugin files that were not part of it. */
    const restore = (directory: string, files: Readonly<Record<string, string>>, isPluginFile: (name: string) => boolean) =>
      Effect.gen(function* () {
        const present = (yield* fs.readDirectory(directory)).filter(isPluginFile)
        yield* Effect.forEach(
          present.filter(name => !(name in files)),
          name => fs.remove(path.join(directory, name)),
          { discard: true },
        )
        yield* Effect.forEach(
          Object.entries(files),
          ([name, contentHash]) =>
            Effect.flatMap(fs.readFileString(path.join(blobs, contentHash)), text => fs.writeFileString(path.join(directory, name), text)),
          { discard: true },
        )
      })

    const append = (entry: Omit<HistoryEntry, 'id' | 'at'>) =>
      Effect.gen(function* () {
        const entries = yield* read
        const created: HistoryEntry = { ...entry, id: (entries.at(-1)?.id ?? 0) + 1, at: Date.now() }
        yield* write([...entries, created])
        return created
      })

    const mark = (id: number, status: EntryStatus, reason?: string) =>
      Effect.flatMap(read, entries =>
        write(entries.map(entry => (entry.id === id ? { ...entry, status, ...(reason === undefined ? {} : { reason }) } : entry))),
      )

    const find = (id: number) => Effect.map(read, entries => Option.fromNullishOr(entries.find(entry => entry.id === id)))

    return { read, snapshot, restore, append, mark, find }
  })

export type PluginHistory = Effect.Success<ReturnType<typeof makePluginHistory>>
