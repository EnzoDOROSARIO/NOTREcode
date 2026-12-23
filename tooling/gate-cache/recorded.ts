import * as Digest from 'effect/crypto/Digest'
import { Effect, FileSystem, Option, Path, Schema } from 'effect'
import type { GateReads } from './cache.ts'

/**
 * A gate's key as the files its last green run really read, recorded by `record-reads.ts` in every process of the run.
 * A declared glob has to match everything a check might read, so an edit of a file no check opens reran them all.
 */

/** What a run read, listed and asked for, repository-relative and sorted. */
export const RecordedReads = Schema.Struct({
  read: Schema.Array(Schema.String),
  listed: Schema.Array(Schema.String),
  probed: Schema.Array(Schema.String),
})
export type RecordedReads = typeof RecordedReads.Type

const ProcessRecord = Schema.Struct({
  ...RecordedReads.fields,
  id: Schema.String,
  unseen: Schema.Array(Schema.String),
  children: Schema.Array(Schema.String),
})

/** What a run's records add up to: the reads, or why they are not all of them. */
export type Recording = { readonly reads: RecordedReads } | { readonly incomplete: string }

/**
 * Native addons that open no checkout file, so loading one leaves a record whole: iroh is the network transport, oxc
 * parses text its caller read. Their own bytes are the lockfile's. Any other addon makes the record incomplete.
 */
const readsNothing = /^addon (?:@number0\/iroh|@?oxc-parser\/)/u

/** The variables that make a Node process, and every Node child it starts, write its record into `directory`. */
export const recordingEnvironment = Effect.fn('gate-cache recording environment')(function* (options: { readonly root: string; readonly directory: string }) {
  const path = yield* Path.Path
  // An absolute path of this module's own folder always has a file URL, so a failure here is a defect, not a gate's error.
  const recorder = yield* Effect.orDie(path.toFileUrl(path.join(import.meta.dirname, 'record-reads.ts')))

  return {
    NODE_OPTIONS: `--import=${recorder.href}`,
    NOTRECODE_RECORD_READS_ROOT: options.root,
    NOTRECODE_RECORD_READS_DIR: options.directory,
    NOTRECODE_RECORD_READS_ID: 'main',
  }
})

/** Fold the records of one run, from its first process down through the children each one names. */
export const recordingOf = Effect.fn('gate-cache recording')(function* (
  directory: string,
): Effect.fn.Return<Recording, never, FileSystem.FileSystem | Path.Path> {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const sets = { read: new Set<string>(), listed: new Set<string>(), probed: new Set<string>() }
  const waiting = ['main']
  for (let id = waiting.pop(); id !== undefined; id = waiting.pop()) {
    const record = yield* fs
      .readFileString(path.join(directory, `${id}.json`))
      .pipe(Effect.flatMap(Schema.decodeUnknownEffect(Schema.fromJsonString(ProcessRecord))), Effect.option)
    if (Option.isNone(record)) return { incomplete: `process ${id} left no record` }
    const hidden = record.value.unseen.filter(entry => !readsNothing.test(entry))
    if (hidden.length > 0) return { incomplete: `it used ${hidden.join(', ')}` }
    for (const kind of ['read', 'listed', 'probed'] as const) for (const file of record.value[kind]) sets[kind].add(file)
    waiting.push(...record.value.children)
  }

  return { reads: { read: [...sets.read].sort(), listed: [...sets.listed].sort(), probed: [...sets.probed].sort() } }
})

/**
 * The hash of what those paths hold now: each file's bytes, each folder's names, and whether each path asked for is a
 * file, a folder or nothing. A path that is gone or new answers differently, so an added and a deleted file count too.
 */
export const recordedKey = Effect.fn('gate-cache recorded key')(function* (options: {
  readonly root: string
  readonly reads: RecordedReads
  /** What the run already read of the tree, shared with the declared globs. */
  readonly known: GateReads
  /** The key of what decides the answer without being read by the check itself (the lockfile, the tool that runs it). */
  readonly base: string
}) {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const digest = yield* Digest.Digest
  const { digests, files, kinds, names } = options.known
  const remember = <A>(memory: Map<string, A>, key: string, answer: Effect.Effect<A>) =>
    Effect.suspend(() => {
      const found = memory.get(key)
      return found === undefined ? Effect.tap(answer, value => Effect.sync(() => memory.set(key, value))) : Effect.succeed(found)
    })
  const at = (file: string) => path.join(options.root, file)
  const content = (file: string) =>
    remember(
      digests,
      file,
      Effect.suspend(() => {
        const bytes = files.get(file)
        return bytes === undefined ? fs.readFile(at(file)) : Effect.succeed(bytes)
      }).pipe(
        Effect.flatMap(bytes => digest.digestHex(Digest.sha256, bytes)),
        Effect.orElseSucceed(() => 'none'),
      ),
    )
  const listing = (folder: string) =>
    remember(
      names,
      folder,
      fs.readDirectory(at(folder)).pipe(
        Effect.map(found => found.toSorted().join('\u0000')),
        Effect.orElseSucceed(() => 'none'),
      ),
    )
  const kind = (file: string) =>
    remember(
      kinds,
      file,
      fs.stat(at(file)).pipe(
        Effect.map(info => info.type),
        Effect.orElseSucceed(() => 'none'),
      ),
    )
  const describe = (label: string, paths: ReadonlyArray<string>, answer: (file: string) => Effect.Effect<string>) =>
    Effect.forEach(paths, file => Effect.map(answer(file), value => `${label}\u0000${file}\u0000${value}`), { concurrency: 16 })
  const lines = [
    options.base,
    ...(yield* describe('read', options.reads.read, content)),
    ...(yield* describe('listed', options.reads.listed, listing)),
    ...(yield* describe('probed', options.reads.probed, kind)),
  ]

  return yield* digest.digestHex(Digest.sha256, new TextEncoder().encode(lines.join('\n')))
}, Effect.provide(Digest.layerWebCrypto))

/** Whether a file the run read was written after it started: its content now need not be what the run saw. */
export const writtenSince = Effect.fn('gate-cache written since')(function* (options: {
  readonly root: string
  readonly reads: RecordedReads
  readonly started: number
}) {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const late = yield* Effect.forEach(
    options.reads.read,
    file =>
      fs.stat(path.join(options.root, file)).pipe(
        Effect.map(info => Option.exists(info.mtime, time => time.getTime() >= options.started)),
        Effect.orElseSucceed(() => false),
      ),
    { concurrency: 16 },
  )

  return late.includes(true)
})
