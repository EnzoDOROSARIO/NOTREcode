import { Effect, FileSystem, Path } from 'effect'
import {
  type InstructionEntry,
  type InstructionMatch,
  type InstructionReason,
  InstructionsError,
  type InstructionScope,
  type ResolveInput,
} from './contracts.ts'
import { makeDocumentCache } from './document-cache.ts'
import type { Frontmatter } from './frontmatter.ts'
import { Glob } from './glob.ts'

export interface DiscoveryOptions {
  /** Directories searched for `fileNames` before the project; `~/` expands to `home`. */
  readonly globalRoots: ReadonlyArray<string>
  /** Instruction file names checked in each directory, in this order. */
  readonly fileNames: ReadonlyArray<string>
  /** Directories, relative to each project directory, whose `.md` files (recursively) are rules. */
  readonly ruleDirectories: ReadonlyArray<string>
  /** Entries whose presence marks the workspace root. */
  readonly workspaceMarkers: ReadonlyArray<string>
  /** Import hops allowed below a discovered document. */
  readonly maxImportDepth: number
  /** Whether a project or directory document may import a file outside the workspace and the global roots. */
  readonly externalImports: 'deny' | 'allow'
  readonly maxBytes: number
  readonly cacheCapacity: number
  readonly racyWindowMillis: number
  /** Expands `~/`; global roots and imports starting with `~/` are skipped without it. */
  readonly home: string | undefined
}

export interface DiscoveredEntry {
  readonly entry: InstructionEntry
  /** Present exactly when the entry loaded. */
  readonly content?: string
}

export interface Discovery {
  readonly workspaceRoot: string
  readonly entries: ReadonlyArray<DiscoveredEntry>
  readonly diagnostics: ReadonlyArray<string>
}

interface Candidate {
  readonly path: string
  readonly scope: InstructionScope
  readonly reason: InstructionReason
  /** Directory `applyTo` patterns are relative to. */
  readonly base: string
  readonly depth: number
}

export const makeDiscovery = (options: DiscoveryOptions) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem
    const path = yield* Path.Path
    const cache = yield* makeDocumentCache({ capacity: options.cacheCapacity, racyWindowMillis: options.racyWindowMillis, maxBytes: options.maxBytes })

    const toPosix = (value: string) => value.split(path.sep).join('/')
    const isWithin = (root: string, candidate: string) => {
      const relative = path.relative(root, candidate)
      return relative === '' || (!relative.startsWith('..') && !path.isAbsolute(relative))
    }
    const expandHome = (value: string): string | undefined => {
      if (value !== '~' && !value.startsWith('~/')) return value
      return options.home === undefined ? undefined : path.join(options.home, value.slice(1))
    }
    const isDirectory = (directory: string) =>
      fs.stat(directory).pipe(
        Effect.map(info => info.type === 'Directory'),
        Effect.orElseSucceed(() => false),
      )
    const realOrSelf = (value: string) => fs.realPath(value).pipe(Effect.orElseSucceed(() => value))

    const findWorkspaceRoot = (cwd: string) =>
      Effect.gen(function* () {
        let directory = cwd
        while (true) {
          for (const marker of options.workspaceMarkers)
            if (yield* fs.exists(path.join(directory, marker)).pipe(Effect.orElseSucceed(() => false))) return directory
          const parent = path.dirname(directory)
          if (parent === directory) return cwd
          directory = parent
        }
      })

    /** Directories from `root` down to `leaf`, both included. `leaf` must be within `root`. */
    const chain = (root: string, leaf: string): Array<string> => {
      const directories: Array<string> = []
      let directory = leaf
      while (isWithin(root, directory)) {
        directories.unshift(directory)
        if (directory === root) break
        directory = path.dirname(directory)
      }
      return directories
    }

    const ruleFiles = (directory: string) =>
      Effect.forEach(options.ruleDirectories, relative => {
        const rulesDirectory = path.join(directory, relative)
        return fs.readDirectory(rulesDirectory, { recursive: true }).pipe(
          Effect.map(names =>
            names
              .filter(name => name.endsWith('.md'))
              .map(name => path.join(rulesDirectory, name))
              .toSorted(),
          ),
          Effect.orElseSucceed((): Array<string> => []),
        )
      }).pipe(Effect.map(lists => lists.flat()))

    const candidatesIn = (directory: string, scope: InstructionScope, reason: InstructionReason, base: string) =>
      Effect.gen(function* () {
        const rules = scope === 'global' ? [] : yield* ruleFiles(directory)
        return [...options.fileNames.map(name => path.join(directory, name)), ...rules].map((file): Candidate => ({
          path: file,
          scope,
          reason,
          base,
          depth: 0,
        }))
      })

    const discover = Effect.fn('instructions discover')(function* (input: ResolveInput) {
      if (!path.isAbsolute(input.cwd))
        return yield* new InstructionsError({
          message: `cwd must be an absolute path, got ${input.cwd}`,
          recovery: 'pass the absolute directory the work happens in',
        })
      const cwd = path.resolve(input.cwd)
      if (!(yield* isDirectory(cwd)))
        return yield* new InstructionsError({ message: `cwd ${cwd} is not a directory`, recovery: 'pass an existing directory as cwd' })
      const workspaceRoot = input.workspaceRoot === undefined ? yield* findWorkspaceRoot(cwd) : path.resolve(cwd, input.workspaceRoot)
      if (!isWithin(workspaceRoot, cwd))
        return yield* new InstructionsError({
          message: `cwd ${cwd} is outside the workspace root ${workspaceRoot}`,
          recovery: 'pass a workspaceRoot that contains cwd, or omit it to detect the root from .jj/.git',
        })
      const touched = (input.paths ?? []).map(file => path.resolve(cwd, file))

      const globalRoots = options.globalRoots.flatMap(configured => {
        const root = expandHome(configured)
        return root === undefined ? [] : [root]
      })
      const trustedRoots = yield* Effect.forEach([workspaceRoot, ...globalRoots], realOrSelf, { concurrency: 'unbounded' })
      const ancestors = chain(workspaceRoot, cwd)

      const leaves = yield* Effect.forEach(
        touched,
        file => Effect.map(isDirectory(file), directory => ({ file, leaf: directory ? file : path.dirname(file) })),
        { concurrency: 'unbounded' },
      )
      const nested = new Map<string, string>()
      for (const { file, leaf } of leaves) {
        if (!isWithin(workspaceRoot, leaf)) continue
        for (const directory of chain(workspaceRoot, leaf)) if (!ancestors.includes(directory) && !nested.has(directory)) nested.set(directory, file)
      }
      const nestedOrder = [...nested.keys()].toSorted(
        (left, right) => chain(workspaceRoot, left).length - chain(workspaceRoot, right).length || left.localeCompare(right),
      )

      const groups = yield* Effect.forEach(
        [
          ...globalRoots.map(root => candidatesIn(root, 'global', { _tag: 'GlobalRoot', root }, workspaceRoot)),
          ...ancestors.map(directory => candidatesIn(directory, 'project', { _tag: 'Ancestor', directory, cwd }, directory)),
          ...nestedOrder.map(directory =>
            candidatesIn(directory, 'directory', { _tag: 'Nested', directory, touched: nested.get(directory) ?? directory }, directory),
          ),
        ],
        group => group,
        { concurrency: 'unbounded' },
      )
      const candidates = groups.flat()

      const entries: Array<DiscoveredEntry> = []
      const diagnostics: Array<string> = []
      const seen = new Set<string>()

      const applicability = (frontmatter: Frontmatter, base: string): InstructionMatch | 'always' | 'none' => {
        if (frontmatter.applyTo.length === 0 || frontmatter.alwaysApply) return 'always'
        if (frontmatter.applyTo.some(Glob.matchesEverything)) return 'always'
        for (const pattern of frontmatter.applyTo) {
          const matches = Glob.compile(pattern)
          for (const file of touched) {
            if (!isWithin(base, file)) continue
            if (matches(toPosix(path.relative(base, file)))) return { pattern, path: file }
          }
        }
        return 'none'
      }

      const skip = (candidate: Candidate, problem: string, recovery: string) =>
        entries.push({ entry: { path: candidate.path, scope: candidate.scope, reason: candidate.reason, status: { _tag: 'Skipped', problem, recovery } } })

      const visit = (candidate: Candidate, stack: ReadonlyArray<string>): Effect.Effect<void> =>
        Effect.gen(function* () {
          const read = yield* cache.read(candidate.path)
          if (read._tag === 'Absent') {
            if (candidate.depth > 0)
              skip(candidate, 'imported file not found', 'fix the @path, create the file, or wrap the text in backticks to keep it literal')
            return
          }
          if (read._tag === 'Problem') return skip(candidate, read.problem, read.recovery)
          if (seen.has(read.realPath)) {
            if (stack.includes(read.realPath))
              diagnostics.push(
                `import cycle: ${candidate.reason._tag === 'Imported' ? candidate.reason.by : candidate.path} imports ${candidate.path} again; ignored`,
              )
            return
          }
          seen.add(read.realPath)
          const document = read.document
          const frontmatter = document.parsed.frontmatter
          if (document.parsed.frontmatterProblem !== undefined)
            diagnostics.push(`${candidate.path}: frontmatter ignored (${document.parsed.frontmatterProblem}); the file loads unfiltered`)
          const applies = applicability(frontmatter, candidate.base)
          const entry: InstructionEntry = {
            path: candidate.path,
            scope: candidate.scope,
            reason: candidate.reason,
            status: applies === 'none' ? { _tag: 'NotApplicable' } : { _tag: 'Loaded' },
            hash: document.hash,
            bytes: read.bytes,
            fromCache: read.fromCache,
            ...(frontmatter.applyTo.length > 0 ? { applyTo: frontmatter.applyTo, alwaysApply: frontmatter.alwaysApply } : {}),
            ...(frontmatter.description === undefined ? {} : { description: frontmatter.description }),
            ...(typeof applies === 'object' ? { matched: applies } : {}),
          }
          if (applies === 'none') {
            entries.push({ entry })
            return
          }
          entries.push({ entry, content: document.parsed.body })
          const directory = path.dirname(candidate.path)
          for (const reference of document.imports) {
            const expanded = expandHome(reference)
            const importReason: InstructionReason = { _tag: 'Imported', by: candidate.path, depth: candidate.depth + 1 }
            const target = expanded === undefined ? reference : path.resolve(directory, expanded)
            const imported: Candidate = { path: target, scope: candidate.scope, reason: importReason, base: candidate.base, depth: candidate.depth + 1 }
            if (expanded === undefined) {
              skip(imported, 'home directory unknown', 'set the plugin option home, or use a path relative to the importing file')
              continue
            }
            if (candidate.depth + 1 > options.maxImportDepth) {
              skip(
                imported,
                `import depth limit (${options.maxImportDepth}) reached`,
                'import the file from a shallower document, or raise the plugin option maxImportDepth',
              )
              continue
            }
            const resolvedTarget = yield* realOrSelf(target)
            if (
              candidate.scope !== 'global' &&
              options.externalImports === 'deny' &&
              !seen.has(resolvedTarget) &&
              !trustedRoots.some(root => isWithin(root, resolvedTarget))
            ) {
              skip(
                imported,
                'imports a file outside the workspace and the global roots',
                "move the file into the workspace, or set the plugin option externalImports: 'allow'",
              )
              continue
            }
            yield* visit(imported, [...stack, read.realPath])
          }
        })

      for (const candidate of candidates) yield* visit(candidate, [])
      yield* Effect.annotateCurrentSpan({ candidates: candidates.length, loaded: entries.filter(item => item.content !== undefined).length })
      return { workspaceRoot, entries, diagnostics } satisfies Discovery
    })

    return { discover }
  })
