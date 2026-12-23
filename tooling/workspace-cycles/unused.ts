import { Effect, FileSystem, Option, Path } from 'effect'
import { WorkspaceGraph, type WorkspacePackage } from './cycles.ts'

/**
 * Workspace dependencies no source of the package references. A dead edge costs install and link time and can close a
 * cycle for nothing (2026-11-25: `storage-sqlite → kernel`, `sessions → runtime` and six more were never imported).
 * Referenced means a source file names the package as a specifier (`'@notrecode/x'`, `'@notrecode/x/sub'`) or reaches into
 * its directory by path (`apps/cli/src/main.ts` spawned or imported relatively). A nested test package's link to its
 * parent is the test-package convention, not checked.
 */

const sourceFile = /\.(?:ts|tsx|mts|mjs|js|astro)$/
const skippedDirectories = new Set(['node_modules', 'dist'])
/**
 * Dot directories hold run-time state, never a package's sources. Bundles that killed tests left in `apps/cli/.tmp` were read
 * as sources: a lander held 41,345 such files, 852 MB, and each bundle names packages, which hides unused ones (2026-12-23).
 */
const skippedDirectory = (name: string): boolean => name.startsWith('.') || skippedDirectories.has(name)

interface UnusedEdge {
  readonly from: string
  readonly to: string
}

interface ScannedPackage {
  readonly name: string
  /** Repository-relative, `/`-separated. */
  readonly directory: string
  readonly dependencies: ReadonlyArray<string>
  readonly sources: ReadonlyArray<string>
}

const referenced = (input: { readonly sources: ReadonlyArray<string>; readonly name: string; readonly directory: string }): boolean => {
  const needles = [`'${input.name}'`, `"${input.name}"`, `'${input.name}/`, `"${input.name}/`, `${input.directory}/`]
  return input.sources.some(source => needles.some(needle => source.includes(needle)))
}

const unusedOf = (packages: ReadonlyArray<ScannedPackage>): ReadonlyArray<UnusedEdge> => {
  const directories = new Map(packages.map(scanned => [scanned.name, scanned.directory]))
  return packages.flatMap(scanned =>
    scanned.dependencies.flatMap(dependency => {
      const directory = directories.get(dependency)
      if (directory === undefined || scanned.directory.startsWith(`${directory}/`)) return []
      return referenced({ sources: scanned.sources, name: dependency, directory }) ? [] : [{ from: scanned.name, to: dependency }]
    }),
  )
}

/** Every source text under `directory`, skipping build output, `node_modules`, dot directories and nested workspace packages. */
const sourcesUnder = Effect.fn('workspace sources read')(function* (directory: string, packageDirectories: ReadonlySet<string>) {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const files: Array<string> = []
  const walk = (current: string): Effect.Effect<void, never, never> =>
    Effect.gen(function* () {
      const entries = yield* fs.readDirectory(current).pipe(Effect.orElseSucceed((): ReadonlyArray<string> => []))
      for (const entry of entries) {
        if (skippedDirectory(entry)) continue
        const full = path.join(current, entry)
        const info = yield* fs.stat(full).pipe(Effect.option)
        if (Option.isNone(info)) continue
        if (info.value.type === 'Directory') {
          if (!packageDirectories.has(full)) yield* walk(full)
        } else if (sourceFile.test(entry)) files.push(full)
      }
    })
  yield* walk(directory)
  return yield* Effect.forEach(files, file => fs.readFileString(file).pipe(Effect.orElseSucceed(() => '')), { concurrency: 16 })
})

const scan = Effect.fn('workspace usage scan')(function* (input: { readonly root: string; readonly packages: ReadonlyArray<WorkspacePackage> }) {
  const path = yield* Path.Path
  const names = new Set(input.packages.flatMap(workspace => (workspace.name === undefined ? [] : [workspace.name])))
  const packageDirectories = new Set(input.packages.map(workspace => workspace.directory))
  return yield* Effect.forEach(
    input.packages.filter(workspace => workspace.name !== undefined),
    workspace =>
      Effect.map(sourcesUnder(workspace.directory, packageDirectories), (sources): ScannedPackage => ({
        name: workspace.name ?? '',
        directory: path.relative(input.root, workspace.directory).split(path.sep).join('/'),
        dependencies: WorkspaceGraph.dependencyFields
          .flatMap(field => Object.keys(workspace[field] ?? {}))
          .filter(dependency => names.has(dependency) && dependency !== workspace.name),
        sources,
      })),
    { concurrency: 8 },
  )
})

export class WorkspaceUsage {
  static readonly unused = unusedOf
  static readonly scan = scan
}
