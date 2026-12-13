import { Clock, Effect, FileSystem, Option, Path, Schema } from 'effect'
import * as Digest from 'effect/crypto/Digest'

export const EntryStatus = Schema.Literals(['active', 'good', 'rejected', 'reverted'])
export type EntryStatus = typeof EntryStatus.Type

/** File key (`<source>/<file name>`) → sha256 of its content. */
const FileHashes = Schema.Record(Schema.String, Schema.String)
export type FileHashes = typeof FileHashes.Type

/**
 * One attempt to serve a set of plugin files. `manifest` is the content address of the whole set.
 * `active` serves now, `good` served and was superseded, `rejected` never served, `reverted` was condemned or reverted away from.
 */
export const HistoryEntry = Schema.Struct({
  id: Schema.Number,
  at: Schema.Number,
  manifest: Schema.String,
  files: FileHashes,
  status: EntryStatus,
  reason: Schema.optional(Schema.String),
  generation: Schema.optional(Schema.Number),
  /** File keys whose content differs from the entry served before this one. */
  changed: Schema.optional(Schema.Array(Schema.String)),
  /** File contents that must not load again until the file changes (condemned or reverted away from). */
  refused: Schema.optional(FileHashes),
  /**
   * Plugin key → hash of the plugin file together with every file it imports through relative paths. Present only with
   * `plugins.imports: 'closure'`, where a helper file's edit is a new plugin version; `files` still holds the plugin
   * file's own content, which is what `restore` writes back.
   */
  imports: Schema.optional(FileHashes),
})
export type HistoryEntry = typeof HistoryEntry.Type

const HistoryFile = Schema.fromJsonString(Schema.Array(HistoryEntry))

export interface PluginSource {
  /** Stable name, part of every file key; e.g. `installation` or `project`. */
  readonly name: string
  readonly directory: string
}

interface Snapshot {
  readonly manifest: string
  readonly files: FileHashes
  readonly imports: FileHashes
}

export const isPluginFile = (name: string) => name.endsWith('.plugin.ts') && !name.startsWith('.')

type NewEntry = Omit<HistoryEntry, 'id' | 'at'>

/** Entries `history.json` keeps by default; older ones are dropped with the blobs only they referenced. */
const defaultHistoryLimit = 200

/**
 * Which entries survive a commit: the newest `limit`, plus the active one and every entry that refuses content (a
 * condemned version must stay refused however old). Pure, so the rule is testable on its own.
 */
const retainedEntries = (entries: ReadonlyArray<HistoryEntry>, limit: number): ReadonlyArray<HistoryEntry> => {
  const newest = new Set(entries.slice(-limit).map(entry => entry.id))
  return entries.filter(entry => newest.has(entry.id) || entry.status === 'active' || Object.keys(entry.refused ?? {}).length > 0)
}

/**
 * Content-addressed plugin history on disk: every distinct file content is kept once under `blobs/<sha256>`, and every
 * load attempt is an entry in `history.json`. It survives restarts, so a version that worked yesterday can be restored today.
 * `limit` bounds it (default 200 entries): a commit past it drops the oldest entries and the blobs no kept entry uses.
 * Callers serialize writes (the plugin host holds its reload lock).
 */
/** How a plugin file's import graph is hashed, for a host whose `imports` setting is `closure`. */
export type ClosureOf = (file: string) => Effect.Effect<string | undefined>

export const makePluginHistory = (options: {
  readonly root: string
  readonly sources: ReadonlyArray<PluginSource>
  readonly limit?: number | undefined
  /** Off under the plain loader: a plugin file's own content decides its version. */
  readonly closureOf?: ClosureOf | undefined
}) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const digest = yield* Digest.Digest
    const blobs = path.join(options.root, 'blobs')
    const historyPath = path.join(options.root, 'history.json')
    /** The sources this history serves. The plugin host replaces them when a project becomes trusted or untrusted. */
    let sources = options.sources
    yield* fs.makeDirectory(blobs, { recursive: true })
    yield* Effect.forEach(options.sources, source => fs.makeDirectory(source.directory, { recursive: true }), { discard: true })

    const encoder = new TextEncoder()
    const hash = (text: string) => digest.digestHex(Digest.sha256, encoder.encode(text))

    const sourceOf = (key: string) => Option.fromNullishOr(sources.find(source => key.startsWith(`${source.name}/`)))
    const fileOf = (key: string) => Option.map(sourceOf(key), source => path.join(source.directory, key.slice(source.name.length + 1)))

    /** Replaces the served sources; new directories are created so a reload can list them. Callers serialize with the reload lock. */
    const setSources = (next: ReadonlyArray<PluginSource>) =>
      Effect.gen(function* () {
        sources = next
        yield* Effect.forEach(next, source => fs.makeDirectory(source.directory, { recursive: true }), { discard: true })
      })

    const available = Effect.sync(() => sources)

    const read = Effect.gen(function* () {
      if (!(yield* fs.exists(historyPath))) return []
      return yield* Schema.decodeUnknownEffect(HistoryFile)(yield* fs.readFileString(historyPath))
    })
    const write = (entries: ReadonlyArray<HistoryEntry>) =>
      Effect.flatMap(Schema.encodeEffect(HistoryFile)(entries), json =>
        Effect.andThen(fs.writeFileString(`${historyPath}.tmp`, json), fs.rename(`${historyPath}.tmp`, historyPath)),
      )

    /**
     * Content address of a set of plugins: their files' hashes, and each plugin's import-graph hash when the host follows
     * one. A helper edit changes `imports` alone, and must still be a new manifest.
     */
    const manifestOf = (files: FileHashes, imports: FileHashes = {}) =>
      hash(
        [
          ...Object.keys(files)
            .sort()
            .map(key => `${key}:${files[key]}`),
          ...Object.keys(imports)
            .filter(key => key in files)
            .sort()
            .map(key => `${key}~${imports[key]}`),
        ].join('\n'),
      )

    /** Each plugin file's graph hash, for the keys that have one. */
    const importsOf = (files: FileHashes) =>
      Effect.gen(function* () {
        const closure = options.closureOf
        if (closure === undefined) return {}
        const entries = yield* Effect.forEach(Object.keys(files).sort(), key =>
          Effect.map(
            Option.match(fileOf(key), { onNone: () => Effect.succeed(undefined), onSome: file => closure(file) }),
            closureHash => [key, closureHash] as const,
          ),
        )

        return Object.fromEntries(entries.filter((entry): entry is readonly [string, string] => entry[1] !== undefined))
      })

    /** Hashes the content of one plugin file, keeping it as a blob. */
    const store = (file: string) =>
      Effect.gen(function* () {
        const text = yield* fs.readFileString(file)
        const contentHash = yield* hash(text)
        const blob = path.join(blobs, contentHash)
        if (!(yield* fs.exists(blob))) yield* fs.writeFileString(blob, text)

        return contentHash
      })

    const listed = () =>
      Effect.map(
        Effect.forEach(sources, source =>
          Effect.map(fs.readDirectory(source.directory), names => names.filter(isPluginFile).map(name => `${source.name}/${name}`)),
        ),
        keys => keys.flat(),
      )

    /** Hashes and stores the current plugin files of every source. */
    const snapshot = Effect.gen(function* () {
      const keys = yield* listed()
      const hashes = yield* Effect.forEach(keys, key => store(Option.getOrThrow(fileOf(key))), { concurrency: 'unbounded' })
      const files = Object.fromEntries(keys.map((key, index) => [key, hashes[index] ?? '']))
      const imports = yield* importsOf(files)

      return { manifest: yield* manifestOf(files, imports), files, imports } satisfies Snapshot
    })

    /** Makes the source directories hold exactly `files`: writes their blobs back and removes other plugin files. */
    const restore = (files: FileHashes) =>
      Effect.gen(function* () {
        const present = yield* listed()
        yield* Effect.forEach(
          present.filter(key => !(key in files)),
          key => fs.remove(Option.getOrThrow(fileOf(key))),
          { discard: true },
        )
        yield* Effect.forEach(
          Object.entries(files),
          ([key, contentHash]) =>
            Effect.flatMap(fs.readFileString(path.join(blobs, contentHash)), text => fs.writeFileString(Option.getOrThrow(fileOf(key)), text)),
          { discard: true },
        )
      })

    /** Removes the blobs no kept entry references; runs only after a commit dropped entries. */
    const collectBlobs = (kept: ReadonlyArray<HistoryEntry>) =>
      Effect.gen(function* () {
        const referenced = new Set(kept.flatMap(entry => Object.values(entry.files)))
        const stored = yield* fs.readDirectory(blobs)
        const orphans = stored.filter(name => !referenced.has(name))
        yield* Effect.forEach(orphans, name => fs.remove(path.join(blobs, name)), { discard: true })

        return orphans.length
      }).pipe(Effect.withSpan('plugin-history prune'))

    /**
     * Drops the entries that can never be tried again: a `rejected` attempt whose plugin files are all gone (the install
     * rolled its shim back, or the file was deleted) is a failure nobody can fix, and counting it kept `notre doctor` red
     * forever with one more entry per later attempt. A `reverted` entry stays, and so does anything holding refused
     * content: `plugins.revert` restores a reverted version's files from its blobs, and a condemned version must stay
     * condemned.
     */
    const forgetGone = (entries: ReadonlyArray<HistoryEntry>) =>
      Effect.gen(function* () {
        const gone = yield* Effect.forEach(entries, entry =>
          Effect.gen(function* () {
            if (entry.status !== 'rejected' || Object.keys(entry.refused ?? {}).length > 0) return false
            const present = yield* Effect.forEach(
              Object.keys(entry.files),
              key => Option.match(fileOf(key), { onNone: () => Effect.succeed(false), onSome: file => fs.exists(file) }),
              { concurrency: 'unbounded' },
            )

            return !present.some(Boolean)
          }),
        )

        return entries.filter((_, index) => gone[index] !== true)
      })

    /** Appends `entry`, optionally settling the entry it supersedes, in one write, then applies the retention limit. */
    const commit = (change: { readonly append: NewEntry; readonly settle?: { readonly id: number; readonly patch: Partial<NewEntry> } }) =>
      Effect.gen(function* () {
        const entries = yield* read
        const created: HistoryEntry = { ...change.append, id: (entries.at(-1)?.id ?? 0) + 1, at: yield* Clock.currentTimeMillis }
        const settle = change.settle
        const settled = settle === undefined ? entries : entries.map(entry => (entry.id === settle.id ? { ...entry, ...settle.patch } : entry))
        const all = [...settled, created]
        const kept = yield* forgetGone(retainedEntries(all, options.limit ?? defaultHistoryLimit))
        yield* write(kept)
        if (kept.length < all.length) yield* collectBlobs(kept)

        return created
      })

    const find = (id: number) => Effect.map(read, entries => Option.fromNullishOr(entries.find(entry => entry.id === id)))

    /**
     * Drops every entry that never served (status `rejected`) and the blobs only those used. A version that failed to load
     * an installation never adopted is history's record of a mistyped install, not something anyone can fix or revert to:
     * left in, it keeps `doctor` red forever and grows with each attempt.
     */
    const forgetRejected = Effect.gen(function* () {
      const entries = yield* read
      const kept = entries.filter(entry => entry.status !== 'rejected')
      if (kept.length === entries.length) return { forgotten: 0, kept: kept.length }
      yield* write(kept)
      yield* collectBlobs(kept)

      return { forgotten: entries.length - kept.length, kept: kept.length }
    })

    /** Every refused (file key, content hash) pair across the history. */
    const refusals = Effect.map(read, entries => {
      const refused = new Map<string, Set<string>>()
      for (const entry of entries) {
        for (const [key, contentHash] of Object.entries(entry.refused ?? {})) refused.set(key, (refused.get(key) ?? new Set()).add(contentHash))
      }
      return refused
    })

    return { read, snapshot, restore, commit, find, forgetRejected, refusals, manifestOf, importsOf, store, fileOf, setSources, available }
  })
