// oxlint-disable-next-line no-restricted-imports -- a module load hook answers synchronously, and so must the git read behind it: Effect's `ChildProcess` cannot.
import { execFileSync } from 'node:child_process'
// oxlint-disable-next-line no-restricted-imports -- the same hook: Effect's `Digest` answers asynchronously.
import { createHash } from 'node:crypto'
// oxlint-disable-next-line no-restricted-imports -- the same hook, before any Effect runtime loads.
import { existsSync, readFileSync, readdirSync, realpathSync } from 'node:fs'
// oxlint-disable-next-line no-restricted-imports -- `module.registerHooks` is Node's own loader API: no Effect service decides what a module's source is.
import nodeModule from 'node:module'
// oxlint-disable-next-line no-restricted-imports -- the same hook: Effect's `Path` answers through an Effect.
import { fileURLToPath, pathToFileURL } from 'node:url'

/**
 * One revision of a checkout, read whatever the files on disk hold now: a file whose bytes are not that revision's comes
 * from git. The bytes are compared, never HEAD or a time, so the answer is right halfway through a move too.
 */
export interface SourceRevision {
  /** The checkout's real path, no trailing slash. */
  readonly root: string
  readonly commit: string
  /** Every file the revision holds, relative to the root. */
  readonly files: () => Iterable<string>
  /** Whether the revision holds this absolute path. */
  readonly has: (file: string) => boolean
  /** The revision's bytes of a file it holds: `disk` when they are the same, else git's. Throws when git cannot read them. */
  readonly bytesOf: (file: string, disk: Uint8Array | undefined) => Uint8Array
  /** The same as text, for a caller that has not read the disk. */
  readonly textOf: (file: string) => string
  /** The paths, relative to the root, that differ between `commit` and this revision, removed ones included. */
  readonly changedSince: (commit: string) => ReadonlyArray<string>
  /** The files git answered for, relative to the root, in the order they were first asked. */
  readonly replaced: ReadonlySet<string>
}

const workspaceFolders = ['packages', 'plugins', 'apps']

const git = (root: string, args: ReadonlyArray<string>) =>
  execFileSync('git', ['-C', root, ...args], { maxBuffer: 256 * 1_048_576, stdio: ['ignore', 'pipe', 'pipe'] })

const readOrNothing = (file: string): Uint8Array | undefined => {
  try {
    return readFileSync(file)
  } catch {
    return undefined
  }
}

const namesIn = (directory: string): ReadonlyArray<string> => {
  try {
    return readdirSync(directory)
  } catch {
    return []
  }
}

/** Where a link leads; none for one that leads nowhere, which an install cut short leaves behind. */
const targetOf = (link: string): string | undefined => {
  try {
    return realpathSync(link)
  } catch {
    return undefined
  }
}

/** The checkout's revision `commit` (what HEAD names now when absent). Throws where git answers none. */
export const readSourceRevision = (options: { readonly root: string; readonly commit?: string | undefined }): SourceRevision => {
  const root = realpathSync(options.root)
  const commit = git(root, ['rev-parse', '--verify', `${options.commit ?? 'HEAD'}^{commit}`])
    .toString()
    .trim()
  let listed: ReadonlyMap<string, string> | undefined
  // Listed on first use: a commit never changes, so later is as good as now.
  const blobs = () => {
    listed ??= new Map(
      git(root, ['ls-tree', '-r', '-z', commit])
        .toString()
        .split('\0')
        .flatMap(line => {
          const [, blob, name] = /^\d+ blob ([\da-f]+)\t([\s\S]+)$/u.exec(line) ?? []
          return blob === undefined || name === undefined ? [] : [[name, blob] as const]
        }),
    )
    return listed
  }
  const nameOf = (file: string) => (file.startsWith(`${root}/`) ? file.slice(root.length + 1) : undefined)
  const replaced = new Set<string>()
  const bytesOf: SourceRevision['bytesOf'] = (file, disk) => {
    const name = nameOf(file)
    const blob = name === undefined ? undefined : blobs().get(name)
    if (name === undefined || blob === undefined) throw new Error(`${file} is not in revision ${commit}`)
    if (disk !== undefined && createHash('sha1').update(`blob ${disk.byteLength}\0`).update(disk).digest('hex') === blob) return disk
    replaced.add(name)
    return git(root, ['cat-file', 'blob', blob])
  }

  return {
    root,
    commit,
    replaced,
    files: () => blobs().keys(),
    has: file => {
      const name = nameOf(file)
      return name !== undefined && blobs().has(name)
    },
    bytesOf,
    textOf: file => new TextDecoder().decode(bytesOf(file, readOrNothing(file))),
    changedSince: since =>
      git(root, ['diff', '--name-only', '--no-renames', '-z', since, commit])
        .toString()
        .split('\0')
        .filter(name => name !== ''),
  }
}

/** What a manifest's `exports` may hold: a path, a refusal, or a map of subpaths or conditions. */
type Exports = string | null | ReadonlyArray<Exports> | { readonly [key: string]: Exports }

interface Manifest {
  readonly name?: string
  readonly exports?: Exports
}

/** A manifest's `exports` for one subpath under these conditions; no pattern support, because no package here uses one. */
const exportedPath = (exported: Exports | undefined, subpath: string, conditions: ReadonlyArray<string>): string | undefined => {
  if (typeof exported === 'string') return subpath === '.' ? exported : undefined
  if (typeof exported !== 'object' || exported === null) return undefined
  const entries = Object.entries(exported)
  if (entries.some(([key]) => key.startsWith('.'))) {
    const found = entries.find(([key]) => key === subpath)
    return found === undefined ? undefined : exportedPath(found[1], '.', conditions)
  }
  for (const [condition, target] of entries) {
    if (condition !== 'default' && !conditions.includes(condition)) continue
    const answer = exportedPath(target, subpath, conditions)
    if (answer !== undefined) return answer
  }
  return undefined
}

const formatOf = (path: string) => (path.endsWith('.json') ? 'json' : /\.[cm]?tsx?$/u.test(path) ? 'module-typescript' : 'module')

const packageName = /^(@[^/]+\/[^/]+|[^./@:#][^/:]*)(\/.+)?$/u

/**
 * Keeps this process on `revision` for every module it has still to load, whatever an update does to the checkout: its own
 * files come from the revision, its own packages resolve through the revision's manifests, and the installed packages stay
 * the folders their links led to when this was called (an install takes a link away for ~0.1 s, then may point it at another
 * version). pnpm's clean-up of the folders nothing links to any more must wait while such a process runs.
 *
 * Returns how many links it holds. Children this process starts are not covered: they read the disk.
 */
export const pinModules = (revision: SourceRevision) => {
  const { root } = revision
  const links = new Map<string, string>()
  for (const folder of workspaceFolders)
    for (const name of namesIn(`${root}/${folder}`)) {
      const modules = `${root}/${folder}/${name}/node_modules`
      for (const entry of namesIn(modules)) {
        if (entry.startsWith('.')) continue
        for (const each of entry.startsWith('@') ? namesIn(`${modules}/${entry}`).map(inner => `${entry}/${inner}`) : [entry]) {
          const target = targetOf(`${modules}/${each}`)
          if (target?.includes('/node_modules/') === true) links.set(`${folder}/${name} ${each}`, target)
        }
      }
    }

  let owned: ReadonlyMap<string, { readonly directory: string; readonly exports: Exports | undefined }> | undefined
  /** The revision's own packages by name. */
  const packages = () => {
    owned ??= new Map(
      // Listed from the revision, not the disk: an update may have removed a package this process still has to load.
      Array.from(revision.files()).flatMap(file => {
        const [folder = '', name, leaf, ...deeper] = file.split('/')
        if (!workspaceFolders.includes(folder) || leaf !== 'package.json' || deeper.length > 0) return []
        const directory = `${root}/${folder}/${name}`
        const manifest = `${root}/${file}`
        // oxlint-disable-next-line notrecode/no-direct-json-parse -- the hook answers before Effect's Schema may load; the manifest is the revision's own, and a field of another shape names no package.
        const parsed: Manifest = JSON.parse(new TextDecoder().decode(revision.bytesOf(manifest, readOrNothing(manifest))))
        return typeof parsed.name === 'string' ? [[parsed.name, { directory, exports: parsed.exports }] as const] : []
      }),
    )
    return owned
  }
  const base = `${pathToFileURL(root).href}/`
  /** The path of a module of this checkout's own; installed packages are not. */
  const ownPath = (url: string | undefined) => (url?.startsWith(base) === true && !url.includes('/node_modules/') ? fileURLToPath(url) : undefined)

  // Through the module object: Bun has no such export, and a named import would end its binary before the first line.
  nodeModule.registerHooks({
    resolve: (specifier, context, next) => {
      const from = ownPath(context.parentURL)
      if (/^(?:\.{1,2}\/|\/|file:)/u.test(specifier)) {
        const url = URL.canParse(specifier, context.parentURL) ? new URL(specifier, context.parentURL).href : undefined
        const path = ownPath(url)
        return url !== undefined && path !== undefined && revision.has(path) ? { url, shortCircuit: true } : next(specifier, context)
      }
      const [, name, rest = ''] = packageName.exec(specifier) ?? []
      if (from === undefined || name === undefined) return next(specifier, context)
      const [folder, own] = from.slice(root.length + 1).split('/')
      const link = links.get(`${folder}/${own} ${name}`)
      // A package may import itself by name, so its own folder as the parent reads the same `exports` with no link between.
      if (link !== undefined) return next(specifier, { ...context, parentURL: pathToFileURL(`${link}/package.json`).href })
      const target = packages().get(name)
      if (target === undefined) return next(specifier, context)
      const path = exportedPath(target.exports, `.${rest}`, context.conditions)
      return path === undefined
        ? next(specifier, context)
        : { url: pathToFileURL(`${target.directory}/${path.replace(/^\.\//u, '')}`).href, shortCircuit: true }
    },
    load: (url, context, next) => {
      const path = ownPath(url)
      if (path === undefined || !revision.has(path)) return next(url, context)
      // The bytes checked are the bytes compiled: Node is never sent back to a disk that may have moved in between.
      return { format: context.format ?? formatOf(path), source: revision.bytesOf(path, readOrNothing(path)), shortCircuit: true }
    },
  })

  pinned = revision

  return { links: links.size }
}

let pinned: SourceRevision | undefined

/**
 * Starts this process on the revision the checkout holds now (`notre serve --pinned`), before it loads anything else. A
 * checkout whose last update was cut short is a mix of two: its script finishes the move, and the process starts again in
 * place (same pid, same arguments), since the few modules it already loaded may be the mix's. Throws, with what to do in
 * the message, rather than serve a checkout it could not make whole.
 */
const startPinned = (options: { readonly root: string }): void => {
  const marker = `${git(options.root, ['rev-parse', '--absolute-git-dir']).toString().trim()}/${SourcePin.cutMoveFile}`
  if (!existsSync(marker)) pinModules(readSourceRevision(options))
  // Asked again: an update that began while the revision was read may have been changing the installed packages.
  if (!existsSync(marker)) return
  try {
    execFileSync('sh', [marker], { cwd: options.root, maxBuffer: 64 * 1_048_576, stdio: ['ignore', 'pipe', 'pipe'] })
  } catch (error) {
    throw new Error(
      `the last update of ${options.root} was cut short and could not be finished: ${error instanceof Error ? error.message : String(error)}\nhint: fix what it names, then run \`sh ${marker}\` and start notre serve again`,
      { cause: error },
    )
  }
  const { execPath, execArgv, argv, execve } = process
  if (existsSync(marker) || execve === undefined)
    throw new Error(
      `the last update of ${options.root} was cut short${existsSync(marker) ? ` and ${marker} did not finish it` : ' and is finished now'}\nhint: start notre serve again`,
    )
  execve.call(process, execPath, [execPath, ...execArgv, ...argv.slice(1)], process.env)
}

/** The process's own pin (`notre serve --pinned`). */
export class SourcePin {
  /** The script an update leaves in the git directory while it moves the checkout (`CutMove.file` in the plugin manager, which writes it). */
  static readonly cutMoveFile = 'notrecode-update.sh'
  /** The revision this process stays on; none when it reads the disk like any other. */
  static readonly revision = (): SourceRevision | undefined => pinned
  static readonly start = startPinned
}
