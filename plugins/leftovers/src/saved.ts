import { Effect, type FileSystem, Option, type Path } from 'effect'

/**
 * Where "Save files" puts its copies, and whether a file still has one. Nothing records a save: the copy itself is the
 * proof, read again before every removal, so a file edited after it was saved counts as unsaved.
 */

interface Deps {
  readonly fs: FileSystem.FileSystem
  readonly path: Path.Path
}

/** The folder clean-up never touches: every save makes its own folder in it. */
const rootOf = (path: Path.Path, home: string) => path.join(home, 'leftovers', 'rescued')

/**
 * A leftover's id as a short folder name, `workspace:60e29019-bbd8-…` as `60e29019`: a person reads it in the row. Two
 * leftovers may share one, which costs nothing: a copy only counts with the same path and the same bytes.
 */
const nameOf = (id: string) =>
  id
    .replace(/^[a-z-]+:/u, '')
    .replace(/^([0-9a-f]{8})(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/u, '$1')
    .replace(/[^a-zA-Z0-9._-]+/gu, '_')

const folderOf = (path: Path.Path, input: { readonly home: string; readonly id: string; readonly at: number }) =>
  path.join(rootOf(path, input.home), `${nameOf(input.id)}-${String(input.at)}`)

/** The folders earlier saves of this leftover made, newest first. */
const foldersOf = (deps: Deps, input: { readonly home: string; readonly id: string }) =>
  deps.fs.readDirectory(rootOf(deps.path, input.home)).pipe(
    Effect.map(names => {
      const prefix = `${nameOf(input.id)}-`
      return names
        .filter(name => name.startsWith(prefix) && /^\d+$/u.test(name.slice(prefix.length)))
        .sort((left, right) => Number(right.slice(prefix.length)) - Number(left.slice(prefix.length)))
        .map(name => deps.path.join(rootOf(deps.path, input.home), name))
    }),
    Effect.orElseSucceed((): ReadonlyArray<string> => []),
  )

const chunk = 256 * 1024

const sameChunk = (left: Uint8Array, right: Uint8Array) => left.length === right.length && left.every((byte, index) => byte === right[index])

/** Whether two files hold the same bytes, read a piece at a time: a saved recording may be larger than the memory to spare. */
const sameBytes = Effect.fn('saved same-bytes')(function* (fs: FileSystem.FileSystem, left: string, right: string) {
  const one = yield* fs.open(left, { flag: 'r' })
  const other = yield* fs.open(right, { flag: 'r' })
  while (true) {
    // oxlint-disable-next-line effect-antislop/no-sequential-effect-yield-in-loop -- each piece decides whether the next is read
    const [a, b] = yield* Effect.all([one.readAlloc(chunk), other.readAlloc(chunk)])
    if (Option.isNone(a) || Option.isNone(b)) return Option.isNone(a) && Option.isNone(b)
    if (!sameChunk(a.value, b.value)) return false
  }
}, Effect.scoped)

/** Whether `folder` holds `file`, asking the disk once per directory: most candidates miss, and a missing one costs nothing more. */
const listing = (deps: Deps, folder: string) => {
  const known = new Map<string, ReadonlySet<string>>()
  const entries = (directory: string): Effect.Effect<ReadonlySet<string>> =>
    Effect.gen(function* () {
      const seen = known.get(directory)
      if (seen !== undefined) return seen
      const there = directory === '.' || (yield* entries(deps.path.dirname(directory))).has(deps.path.basename(directory))
      const names = there ? yield* deps.fs.readDirectory(deps.path.join(folder, directory)).pipe(Effect.orElseSucceed((): ReadonlyArray<string> => [])) : []
      const set = new Set(names)
      known.set(directory, set)

      return set
    })

  return (file: string) => Effect.map(entries(deps.path.dirname(file)), names => names.has(deps.path.basename(file)))
}

/** Files that have the same bytes elsewhere, and the folders that hold them. */
interface Copied {
  readonly files: ReadonlySet<string>
  readonly places: ReadonlyArray<string>
  /** Files a place holds under the same path with other bytes: one of the two was changed or replaced since. */
  readonly differing: ReadonlyMap<string, string>
}

/**
 * Which of `files` under `root` also lie, at the same path and byte for byte, in one of `places`. A copy that is itself
 * inside `root`, or a link into it, would go with it and never counts; a file or copy that cannot be read does not either.
 */
const copiedOf = Effect.fn('saved copies')(function* (
  deps: Deps,
  input: { readonly root: string; readonly files: ReadonlyArray<string>; readonly places: ReadonlyArray<string> },
) {
  const none: Copied = { files: new Set(), places: [], differing: new Map() }
  if (input.files.length === 0 || input.places.length === 0) return none
  const real = yield* deps.fs.realPath(input.root).pipe(Effect.option)
  if (Option.isNone(real)) return none
  const inside = (file: string) => file === real.value || file.startsWith(`${real.value}${deps.path.sep}`)
  const candidates = input.places.map(folder => ({ folder, has: listing(deps, folder) }))
  const differing = new Map<string, string>()
  const isCopy = (folder: string, file: string) =>
    Effect.gen(function* () {
      const original = deps.path.join(input.root, file)
      const copy = yield* deps.fs.realPath(deps.path.join(folder, file))
      if (inside(copy)) return false
      const [one, other] = yield* Effect.all([deps.fs.stat(original), deps.fs.stat(copy)])
      if (one.type !== 'File' || other.type !== 'File') return false
      const same = one.size === other.size && (yield* sameBytes(deps.fs, original, copy))
      if (!same && !differing.has(file)) differing.set(file, folder)

      return same
    }).pipe(Effect.orElseSucceed(() => false))
  const found = yield* Effect.forEach(
    input.files,
    file =>
      Effect.findFirst(candidates, candidate =>
        Effect.flatMap(candidate.has(file), has => (has ? isCopy(candidate.folder, file) : Effect.succeed(false))),
      ).pipe(Effect.map(Option.map(candidate => ({ file, folder: candidate.folder })))),
    { concurrency: 8 },
  )
  const copied = found.flatMap(Option.toArray)

  return {
    files: new Set(copied.map(entry => entry.file)),
    places: input.places.filter(place => copied.some(entry => entry.folder === place)),
    differing,
  } satisfies Copied
})

/** `asked` when it is a folder a save made, itself and not a link: the only thing `leftovers.openSaved` shows. */
const madeBySave = Effect.fn('saved made-by-save')(function* (deps: Deps, input: { readonly home: string; readonly asked: string }) {
  const name = deps.path.basename(input.asked)
  if (!/-\d+$/u.test(name) || deps.path.join(rootOf(deps.path, input.home), name) !== input.asked) return false
  const root = yield* deps.fs.realPath(rootOf(deps.path, input.home))
  if ((yield* deps.fs.realPath(input.asked)) !== deps.path.join(root, name)) return false
  const info = yield* deps.fs.stat(input.asked)

  return info.type === 'Directory'
})

/** What a save and the check of a save share, so both always mean the same folder. */
export class SavedFiles {
  static readonly rootOf = rootOf
  static readonly folderOf = folderOf
  static readonly foldersOf = foldersOf
  static readonly copiedOf = copiedOf
  static readonly madeBySave = madeBySave
}
