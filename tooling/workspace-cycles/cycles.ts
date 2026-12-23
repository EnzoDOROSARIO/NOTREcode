import { Effect, FileSystem, Path, Schema } from 'effect'

/** The dependency fields pnpm links between workspace packages; a devDependency closes a cycle just like a dependency. */
const dependencyFields = ['dependencies', 'devDependencies', 'peerDependencies', 'optionalDependencies'] as const

const DependencyMap = Schema.optional(Schema.Record(Schema.String, Schema.String))

export const PackageManifest = Schema.Struct({
  name: Schema.optional(Schema.String),
  dependencies: DependencyMap,
  devDependencies: DependencyMap,
  peerDependencies: DependencyMap,
  optionalDependencies: DependencyMap,
})
export type PackageManifest = typeof PackageManifest.Type

/** A manifest and the directory it was read from. */
export type WorkspacePackage = PackageManifest & { readonly directory: string }

interface WorkspaceEdge {
  readonly from: string
  readonly to: string
  readonly field: (typeof dependencyFields)[number]
}

const edgesOf = (manifests: ReadonlyArray<PackageManifest>): ReadonlyArray<WorkspaceEdge> => {
  const names = new Set(manifests.flatMap(manifest => (manifest.name === undefined ? [] : [manifest.name])))
  return manifests.flatMap(manifest =>
    manifest.name === undefined
      ? []
      : dependencyFields.flatMap(field =>
          Object.keys(manifest[field] ?? {})
            .filter(dependency => names.has(dependency) && dependency !== manifest.name)
            .map(dependency => ({ from: manifest.name ?? '', to: dependency, field })),
        ),
  )
}

interface WorkspaceCycle {
  /** Every package of the strongly connected component: each reaches every other. */
  readonly members: ReadonlyArray<string>
  /** One shortest closed path through the component's first member, as an example to break. */
  readonly path: ReadonlyArray<WorkspaceEdge>
}

/** Every strongly connected component with more than one package. */
const cyclesOf = (edges: ReadonlyArray<WorkspaceEdge>): ReadonlyArray<WorkspaceCycle> => {
  const outgoing = new Map<string, Array<WorkspaceEdge>>()
  for (const edge of edges) outgoing.set(edge.from, [...(outgoing.get(edge.from) ?? []), edge])
  const nodes = [...new Set(edges.flatMap(edge => [edge.from, edge.to]))].toSorted()

  // Tarjan's strongly connected components.
  const index = new Map<string, number>()
  const lowLink = new Map<string, number>()
  const stack: Array<string> = []
  const onStack = new Set<string>()
  const components: Array<ReadonlyArray<string>> = []
  const visit = (node: string): void => {
    index.set(node, index.size)
    lowLink.set(node, index.get(node) ?? 0)
    stack.push(node)
    onStack.add(node)
    for (const edge of outgoing.get(node) ?? []) {
      if (!index.has(edge.to)) {
        visit(edge.to)
        lowLink.set(node, Math.min(lowLink.get(node) ?? 0, lowLink.get(edge.to) ?? 0))
      } else if (onStack.has(edge.to)) lowLink.set(node, Math.min(lowLink.get(node) ?? 0, index.get(edge.to) ?? 0))
    }
    if (lowLink.get(node) !== index.get(node)) return
    const component: Array<string> = []
    for (let member = stack.pop(); member !== undefined; member = stack.pop()) {
      onStack.delete(member)
      component.push(member)
      if (member === node) break
    }
    if (component.length > 1) components.push(component.toSorted())
  }
  for (const node of nodes) if (!index.has(node)) visit(node)

  return components.map(component => {
    const members = new Set(component)
    const start = component[0] ?? ''
    // Shortest path from `start` back to itself inside the component.
    const previous = new Map<string, WorkspaceEdge>()
    const queue = [start]
    for (let cursor = queue.shift(); cursor !== undefined; cursor = queue.shift()) {
      for (const edge of outgoing.get(cursor) ?? []) {
        if (!members.has(edge.to) || previous.has(edge.to)) continue
        previous.set(edge.to, edge)
        if (edge.to === start) break
        queue.push(edge.to)
      }
      if (previous.has(start)) break
    }
    const path: Array<WorkspaceEdge> = []
    for (let edge = previous.get(start); edge !== undefined; edge = edge.from === start ? undefined : previous.get(edge.from)) path.unshift(edge)
    return { members: component, path }
  })
}

const describe = (cycle: WorkspaceCycle): string =>
  `${[cycle.path[0]?.from ?? '', ...cycle.path.map(edge => `${edge.field === 'dependencies' ? '' : `(${edge.field}) `}${edge.to}`)].join(' → ')}` +
  (cycle.members.length > cycle.path.length ? ` (one of ${cycle.members.length} packages that all reach each other: ${cycle.members.join(', ')})` : '')

/** The `packages:` globs of pnpm-workspace.yaml; only literal segments and `*` segments are used in this repo. */
const workspaceGlobs = (yaml: string): ReadonlyArray<string> => {
  const lines = yaml.split('\n')
  const start = lines.findIndex(line => line.trim() === 'packages:')
  const globs: Array<string> = []
  for (const line of lines.slice(start + 1)) {
    if (line.trim().startsWith('#')) continue
    const match = /^\s+-\s+['"]?([^'"]+)['"]?\s*$/.exec(line)
    if (match?.[1] === undefined) break
    globs.push(match[1])
  }
  return globs
}

const decodeManifest = Schema.decodeUnknownEffect(Schema.fromJsonString(PackageManifest))

/** Where every workspace package under `root` keeps its manifest, found through its pnpm-workspace.yaml. */
const manifestPathsOf = Effect.fn('workspace manifest paths')(function* (root: string) {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path
  const globs = workspaceGlobs(yield* fs.readFileString(path.join(root, 'pnpm-workspace.yaml')))
  const expand = (directories: ReadonlyArray<string>, segment: string) =>
    segment === '*'
      ? Effect.map(
          Effect.forEach(directories, directory =>
            fs.readDirectory(directory).pipe(
              Effect.map(entries => entries.map(entry => path.join(directory, entry))),
              Effect.orElseSucceed((): ReadonlyArray<string> => []),
            ),
          ),
          nested => nested.flat(),
        )
      : Effect.succeed(directories.map(directory => path.join(directory, segment)))
  const start = (): ReadonlyArray<string> => [root]
  const directories = yield* Effect.forEach(globs, glob => Effect.reduce(glob.split('/'), start, expand))
  return yield* Effect.filter(
    directories.flat().map(directory => path.join(directory, 'package.json')),
    manifestPath => fs.exists(manifestPath).pipe(Effect.orElseSucceed(() => false)),
  )
})

/** The manifests of every workspace package under `root`. */
const load = Effect.fn('workspace manifests load')(function* (root: string) {
  const fs = yield* FileSystem.FileSystem
  const path = yield* Path.Path

  return yield* Effect.forEach(yield* manifestPathsOf(root), manifestPath =>
    Effect.map(Effect.flatMap(fs.readFileString(manifestPath), decodeManifest), (manifest): WorkspacePackage => ({
      ...manifest,
      directory: path.dirname(manifestPath),
    })),
  )
})

/** The workspace packages' dependency graph, as pnpm links it, and its cycles. */
export class WorkspaceGraph {
  static readonly dependencyFields = dependencyFields
  static readonly manifestPaths = manifestPathsOf
  static readonly load = load
  static readonly edges = edgesOf
  static readonly cycles = cyclesOf
  static readonly describe = describe
}
