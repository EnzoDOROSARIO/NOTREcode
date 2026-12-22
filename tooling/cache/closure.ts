import { Effect } from 'effect'
import { Digest } from 'effect/crypto'
import { digest, type Tree } from './inputs.ts'

/**
 * What one test file's pass depends on, as content-addressed parts. A landing changes a few files; every other test
 * file's closure keeps the same ids, so its pass still describes these bytes and it does not run again.
 *
 * The closure is what the checkout already records, never a hash of the whole tree: the modules Vitest's record says the
 * file loaded, the files main-check traced it reading, the listing of every folder it listed, and whether each path it
 * probed exists. The listing and the probes are what make a fixture the test reads through the FileSystem an input of
 * its pass without an import edge.
 */

const knownFolders = new WeakMap<Tree, ReadonlySet<string>>()

/** Every folder with a tracked file under it, the root included: a probe of one of them answers "present". */
const foldersOf = (tree: Tree) => {
  const known = knownFolders.get(tree)
  if (known !== undefined) return known
  const folders = new Set<string>(['.'])
  for (const file of tree.keys())
    for (let at = file.lastIndexOf('/'); at > 0 && !folders.has(file.slice(0, at)); at = file.lastIndexOf('/', at - 1)) folders.add(file.slice(0, at))
  knownFolders.set(tree, folders)
  return folders
}

/** The ids of one test file's closure: `<path> <mode> <blob>` for every file, plus a listing or a probe answer per path. */
export const closureParts = Effect.fn('cache closure parts')(function* (input: {
  readonly file: string
  readonly tree: Tree
  /** The repository files the file's last recorded run loaded; `undefined` for a file no record knows. */
  readonly modules: ReadonlyArray<string> | undefined
  readonly trace: { readonly read: ReadonlyArray<string>; readonly listed: ReadonlyArray<string>; readonly probed: ReadonlyArray<string> } | undefined
  /** A folder's tracked listing, as one digest: a file added to or removed from it moves the key of every file that listed it. */
  readonly listing: (folder: string) => Effect.Effect<string>
}) {
  if (input.modules === undefined) return undefined
  const paths = new Set(input.modules)
  for (const path of input.trace?.read ?? []) paths.add(path)
  const parts = [...paths].sort().map(path => `${path} ${input.tree.get(path) ?? 'missing'}`)
  for (const folder of [...new Set(input.trace?.listed ?? [])].sort()) parts.push(`listed ${folder} ${yield* input.listing(folder)}`)

  const folders = foldersOf(input.tree)
  for (const path of [...new Set(input.trace?.probed ?? [])].sort())
    parts.push(`probe ${path} ${input.tree.has(path) || folders.has(path) ? 'present' : 'absent'}`)
  return parts
})

/**
 * One folder's listing as a digest of the tracked names under it. Memoized per run: the same folder is listed by
 * hundreds of test files, and the tree does not move while a key is computed.
 */
export const listingOf = (tree: Tree) => {
  const seen = new Map<string, Effect.Effect<string>>()
  return (folder: string): Effect.Effect<string> => {
    const known = seen.get(folder)
    if (known !== undefined) return known
    // The trace names the checkout root `.`, and every tracked path is under it.
    const prefix = folder === '.' ? '' : `${folder}/`
    const names = [...tree.keys()].filter(path => path.startsWith(prefix)).map(path => path.slice(prefix.length))
    // Provided here so a listing is a plain `Effect<string>`: every caller already runs inside its own layers.
    const value = digest([`listing ${folder}`, ...names.sort()]).pipe(Effect.provide(Digest.layerWebCrypto))
    seen.set(folder, value)
    return value
  }
}
