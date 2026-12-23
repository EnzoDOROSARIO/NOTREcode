import { Effect, FileSystem, Path, Schema } from 'effect'
import { Digest } from 'effect/crypto'
import { type Links, TrackedLinks } from '@notrecode/project-checks/tracked-links'
import { type Installed, isInstalledPath } from './installed.ts'
import { digest, type Tree } from './inputs.ts'

/**
 * What one test file's pass depends on, as content-addressed parts. A landing changes a few files; every other test
 * file's closure keeps the same ids, so its pass still describes these bytes and it does not run again.
 *
 * The closure is what the checkout already records, never a hash of the whole tree: the modules Vitest's record says the
 * file loaded, the files main-check traced it reading, the listing of every folder it listed, and whether each path it
 * probed exists. The listing and the probes are what make a fixture the test reads through the FileSystem an input of
 * its pass without an import edge.
 *
 * Which file an import reaches is an input too, and no loaded file shows it: a package whose `exports` point elsewhere
 * while the old target stays changed nothing the test loaded (`manifestsOf`, `resolutionParts`).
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

/** The tree's symlinks, read once per run. */
export const linksOf = (input: { readonly cwd: string; readonly tree: Tree }) =>
  TrackedLinks.read({ cwd: input.cwd, tracked: [...input.tree].filter(([, id]) => id.startsWith('120000 ')).map(([link]) => link) })

/**
 * The manifests that decide how the given files are reached and what they reach: for each, every `package.json` place from
 * its folder up to the nearest one that exists. The empty places count, because a manifest added there takes over.
 */
const manifestsOf = (tree: Tree, paths: Iterable<string>) => {
  const places = new Set<string>()
  const climbed = new Set<string>()
  for (const file of paths) {
    if (isInstalledPath(file)) continue
    let folder = file
    while (folder !== '') {
      folder = folder.slice(0, Math.max(0, folder.lastIndexOf('/')))
      if (climbed.has(folder)) break
      climbed.add(folder)
      const place = folder === '' ? 'package.json' : `${folder}/package.json`
      places.add(place)
      if (tree.has(place)) break
    }
  }

  return places
}

const decodeObject = Schema.decodeUnknownOption(Schema.fromJsonString(Schema.Record(Schema.String, Schema.Unknown)))

/** A tsconfig without the fields that only name what `tsc` checks: an edited `include` says nothing about a test. */
const compilerPart = (text: string) => {
  const config = decodeObject(text)
  if (config._tag === 'None') return text
  const { include: _include, exclude: _exclude, files: _files, references: _references, ...rest } = config.value

  return JSON.stringify(rest)
}

/**
 * What decides an import for every test of the checkout: the compiler options (`paths`, `baseUrl`, …) and how pnpm lays
 * packages out. The installed lockfile and `vitest.config.ts` with its modules are in the key already.
 */
export const resolutionParts = Effect.fn('cache resolution parts')(function* (input: { readonly cwd: string; readonly tree: Tree }) {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const configs = [...input.tree.keys()].filter(file => /(?:^|\/)tsconfig[^/]*\.json$/u.test(file)).sort()
  const compiled = yield* Effect.forEach(configs, file =>
    Effect.map(fs.readFileString(path.join(input.cwd, file)), text => `compiler ${file} ${compilerPart(text)}`),
  )

  return [...compiled, ...['pnpm-workspace.yaml', '.npmrc'].map(file => `layout ${file} ${input.tree.get(file) ?? 'missing'}`)]
})

/** The ids of one test file's closure: `<path> <mode> <blob>` for every file, plus a listing or a probe answer per path. */
export const closureParts = Effect.fn('cache closure parts')(function* (input: {
  readonly file: string
  readonly tree: Tree
  /** The repository files the file's last recorded run loaded; `undefined` for a file no record knows. */
  readonly modules: ReadonlyArray<string> | undefined
  readonly trace: { readonly read: ReadonlyArray<string>; readonly listed: ReadonlyArray<string>; readonly probed: ReadonlyArray<string> } | undefined
  readonly links: Links
  /** A folder's tracked listing, as one digest: a file added to or removed from it moves the key of every file that listed it. */
  readonly listing: (folder: string) => Effect.Effect<string>
  readonly installed: Installed
}) {
  if (input.modules === undefined) return undefined
  const read = TrackedLinks.behind(input.links, [...input.modules, ...(input.trace?.read ?? [])])
  const listed = TrackedLinks.behind(input.links, input.trace?.listed ?? [])
  const probed = TrackedLinks.behind(input.links, input.trace?.probed ?? [])
  if (read === undefined || listed === undefined || probed === undefined) return undefined
  const paths = new Set([...read.paths, ...read.followed, ...listed.followed, ...probed.followed])
  const parts = [...paths].sort().map(path => `${path} ${input.tree.get(path) ?? 'missing'}`)
  for (const place of [...manifestsOf(input.tree, paths)].sort()) parts.push(`manifest ${place} ${input.tree.get(place) ?? 'missing'}`)
  for (const folder of [...new Set(listed.paths)].sort()) parts.push(`listed ${folder} ${yield* input.listing(folder)}`)

  // The tracked tree calls every installed path missing: these say what is really there.
  for (const path of [...new Set([...read.paths, ...probed.paths])].filter(isInstalledPath).sort())
    parts.push(`installed ${path} ${yield* input.installed({ path, names: false })}`)
  for (const path of [...new Set(listed.paths)].filter(isInstalledPath).sort())
    parts.push(`installed names ${path} ${yield* input.installed({ path, names: true })}`)

  const folders = foldersOf(input.tree)
  for (const path of [...new Set(probed.paths)].sort()) parts.push(`probe ${path} ${input.tree.has(path) || folders.has(path) ? 'present' : 'absent'}`)
  return parts
})

/**
 * One folder's listing as a digest of the tracked names under it. Memoized per run: the same folder is listed by
 * hundreds of test files, and the tree does not move while a key is computed.
 */
export const listingOf = (tree: Tree) => {
  const seen = new Map<string, Effect.Effect<string>>()
  // Sorted once, so a folder's names are one run of it: a scan of the whole tree per listed folder took 3.4 s of a plan.
  let sorted: ReadonlyArray<string> | undefined
  const startOf = (paths: ReadonlyArray<string>, prefix: string) => {
    let low = 0
    let high = paths.length
    while (low < high) {
      const middle = (low + high) >>> 1
      if ((paths[middle] ?? '') < prefix) low = middle + 1
      else high = middle
    }

    return low
  }

  return (folder: string): Effect.Effect<string> => {
    const known = seen.get(folder)
    if (known !== undefined) return known
    // The trace names the checkout root `.`, and every tracked path is under it.
    const prefix = folder === '.' ? '' : `${folder}/`
    sorted ??= [...tree.keys()].sort()
    const names: Array<string> = []
    for (let at = startOf(sorted, prefix); sorted[at]?.startsWith(prefix) === true; at++) names.push((sorted[at] ?? '').slice(prefix.length))
    // Provided here so a listing is a plain `Effect<string>`: every caller already runs inside its own layers.
    const value = digest([`listing ${folder}`, ...names]).pipe(Effect.provide(Digest.layerWebCrypto))
    seen.set(folder, value)
    return value
  }
}
