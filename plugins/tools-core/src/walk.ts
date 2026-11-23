import { Effect, FileSystem, Glob, Path, type PlatformError } from 'effect'

/** Never walked, ignored or not: VCS metadata and dependency trees dominate a walk and are never what a search wants. */
const skippedDirectories = new Set(['.git', '.jj', '.hg', '.svn', 'node_modules'])

interface IgnoreRule {
  readonly glob: Glob.Glob
  readonly negate: boolean
  readonly directoryOnly: boolean
}

/**
 * The common subset of .gitignore: comments, `!` negation, a trailing `/` for directories, a leading or inner `/`
 * anchoring to the file's directory, and globs. The last matching rule wins, as in git.
 */
export const parseGitignore = (text: string, base: string): ReadonlyArray<IgnoreRule> =>
  text.split(/\r?\n/u).flatMap(raw => {
    const line = raw.trimEnd()
    if (line === '' || line.startsWith('#')) return []
    const negate = line.startsWith('!')
    let pattern = negate ? line.slice(1) : line
    const directoryOnly = pattern.endsWith('/')
    if (directoryOnly) pattern = pattern.slice(0, -1)
    const anchored = pattern.includes('/')
    if (pattern.startsWith('/')) pattern = pattern.slice(1)
    if (pattern === '') return []
    const prefix = base === '' ? '' : `${base}/`
    return [{ glob: Glob.make(anchored ? `${prefix}${pattern}` : `${prefix}**/${pattern}`, { dot: true }), negate, directoryOnly }]
  })

const isIgnored = (rules: ReadonlyArray<IgnoreRule>, relative: string, directory: boolean): boolean => {
  let ignored = false
  for (const rule of rules) if ((!rule.directoryOnly || directory) && Glob.match(rule.glob, relative)) ignored = !rule.negate
  return ignored
}

export interface WalkOptions {
  /** Absolute workspace root. */
  readonly root: string
  /** `/`-separated directory to walk, relative to the root (`''` for the root). */
  readonly base: string
}

/**
 * Lists every non-ignored file under `base` as root-relative `/`-separated paths, sorted. Each .gitignore applies below
 * its directory, including those between the root and `base`. Symbolic links are listed, never followed, so a walk
 * cannot leave the workspace.
 */
export const makeWalker = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  return Effect.fn('workspace walk')(function* (options: WalkOptions) {
    const files: Array<string> = []

    const rulesOf = (directory: string, relative: string) =>
      fs.readFileString(path.join(directory, '.gitignore')).pipe(
        Effect.map(text => parseGitignore(text, relative)),
        Effect.catchReason('PlatformError', 'NotFound', () => Effect.succeed([])),
      )

    const visit = (directory: string, relative: string, inherited: ReadonlyArray<IgnoreRule>): Effect.Effect<void, PlatformError.PlatformError> =>
      Effect.gen(function* () {
        const entries = yield* fs.readDirectoryEntries(directory)
        const gitignore = entries.some(entry => entry.name === '.gitignore') ? yield* rulesOf(directory, relative) : []
        const rules = gitignore.length === 0 ? inherited : [...inherited, ...gitignore]
        const subdirectories: Array<{ readonly absolute: string; readonly relative: string }> = []
        for (const entry of entries) {
          const child = relative === '' ? entry.name : `${relative}/${entry.name}`
          const directoryEntry = entry.type === 'Directory'
          if (directoryEntry && skippedDirectories.has(entry.name)) continue
          if (isIgnored(rules, child, directoryEntry)) continue
          if (directoryEntry) subdirectories.push({ absolute: path.join(directory, entry.name), relative: child })
          else files.push(child)
        }
        yield* Effect.forEach(subdirectories, subdirectory => visit(subdirectory.absolute, subdirectory.relative, rules), {
          concurrency: 16,
          discard: true,
        })
      })

    const segments = options.base === '' ? [] : options.base.split('/')
    const ancestors = segments.map((_, index) => segments.slice(0, index).join('/'))
    const inherited = yield* Effect.forEach(ancestors, relative => rulesOf(path.join(options.root, relative), relative), { concurrency: 'unbounded' })
    yield* visit(path.join(options.root, options.base), options.base, inherited.flat())
    return files.sort()
  })
})

export type Walker = Effect.Success<typeof makeWalker>
