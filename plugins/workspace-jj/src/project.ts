import { Effect, type FileSystem, type Path, Schema } from 'effect'
import { Project, RepoRole, RepoVcs, WorkspaceProjectNotFound } from './contracts.ts'

/** A vcs a thread workspace can branch: a jj repository or a plain git repository. */
export type Vcs = typeof RepoVcs.Type

export interface ResolvedRepo {
  readonly name: string
  readonly project: string
  readonly vcs: Vcs
  readonly role: typeof RepoRole.Type
  /** The revision a workspace starts from; null means the project's configured base. */
  readonly base: string | null
  /** A submodule's superproject, by name; undefined for a member repository. */
  readonly from?: string
  /** A submodule's path relative to its superproject; undefined for a member repository. */
  readonly relative?: string
}

export interface ResolvedProject {
  readonly root: string
  readonly kind: 'single' | 'multi'
  readonly source: typeof Project.Type.source
  readonly repos: ReadonlyArray<ResolvedRepo>
  /** `.code-workspace` folders that are not repositories: listed, never branched. */
  readonly skipped: ReadonlyArray<string>
}

export interface ProjectDeps {
  readonly fs: FileSystem.FileSystem
  readonly path: Path.Path
}

const isDirectory = (deps: ProjectDeps, target: string) =>
  deps.fs.stat(target).pipe(
    Effect.map(info => info.type === 'Directory'),
    Effect.orElseSucceed(() => false),
  )

/** A repository root has `.jj` (Jujutsu owns it, even when colocated) or `.git` (a directory, or a file in a worktree). */
const repoVcs = (deps: ProjectDeps, directory: string): Effect.Effect<Vcs | undefined> =>
  Effect.gen(function* () {
    const { fs, path } = deps
    if (yield* fs.exists(path.join(directory, '.jj')).pipe(Effect.orElseSucceed(() => false))) return 'jj'
    if (yield* fs.exists(path.join(directory, '.git')).pipe(Effect.orElseSucceed(() => false))) return 'git'
    return undefined
  })

/**
 * The nearest ancestor that is a repository root, or undefined. A project path inside a repository is a single-repo
 * project, exactly as `workspaces.create` treats it today.
 */
const enclosingRepo = (deps: ProjectDeps, directory: string) =>
  Effect.gen(function* () {
    const { path } = deps
    let current = path.dirname(directory)
    while (true) {
      const vcs = yield* repoVcs(deps, current)
      if (vcs !== undefined) return { root: current, vcs }
      const parent = path.dirname(current)
      if (parent === current) return undefined
      current = parent
    }
  })

/**
 * Removes `//` and `/* *\/` comments from a `.code-workspace` file while leaving string contents alone: VS Code accepts
 * JSON with comments, and a bare `JSON.parse` would reject many real workspace files.
 */
const stripJsonComments = (text: string): string => {
  let out = ''
  let index = 0
  let inString = false
  while (index < text.length) {
    const char = text[index] ?? ''
    const next = text[index + 1]
    if (inString) {
      out += char
      if (char === '\\') {
        out += next ?? ''
        index += 2
        continue
      }
      if (char === '"') inString = false
      index += 1
      continue
    }
    if (char === '"') {
      inString = true
      out += char
      index += 1
      continue
    }
    if (char === '/' && next === '/') {
      while (index < text.length && text[index] !== '\n') index += 1
      continue
    }
    if (char === '/' && next === '*') {
      index += 2
      while (index < text.length && !(text[index] === '*' && text[index + 1] === '/')) index += 1
      index += 2
      continue
    }
    out += char
    index += 1
  }
  // A trailing comma is legal in JSONC too.
  return out.replace(/,(\s*[}\]])/gu, '$1')
}

interface CodeWorkspaceFolder {
  readonly path: string
  readonly name: string | undefined
}

/** One `folders` entry of a `.code-workspace` file: a path, or a folder with a display name. */
const CodeWorkspaceFolder = Schema.Union([Schema.String, Schema.Struct({ path: Schema.String, name: Schema.optionalKey(Schema.String) })])
const CodeWorkspace = Schema.Struct({ folders: Schema.Array(CodeWorkspaceFolder) })
/** VS Code accepts JSON with comments and a trailing comma; strip those, then decode with a Schema like any other file. */
const DecodedCodeWorkspace = Schema.fromJsonString(CodeWorkspace)

const parseCodeWorkspace = (deps: ProjectDeps, file: string): Effect.Effect<ReadonlyArray<CodeWorkspaceFolder>, WorkspaceProjectNotFound> =>
  Effect.gen(function* () {
    const { fs } = deps
    const invalid = (problem: string) =>
      new WorkspaceProjectNotFound({
        project: file,
        hint: `${problem}. Fix the .code-workspace file (its \`folders\` array lists repository paths), or pass the folder that holds the repositories.`,
      })
    const text = yield* fs.readFileString(file).pipe(Effect.mapError(error => invalid(`it could not be read: ${error.message}`)))
    const parsed = yield* Schema.decodeUnknownEffect(DecodedCodeWorkspace)(stripJsonComments(text)).pipe(
      Effect.mapError(error => invalid(`it is not readable JSON: ${error.message}`)),
    )
    return parsed.folders.flatMap(entry => (typeof entry === 'string' ? [{ path: entry, name: undefined }] : [{ path: entry.path, name: entry.name }]))
  })

/** Submodule paths recorded in `.gitmodules`; empty when the file is absent or has none. */
const submodulePaths = (deps: ProjectDeps, repository: string): Effect.Effect<ReadonlyArray<string>> =>
  Effect.gen(function* () {
    const { fs, path } = deps
    const file = path.join(repository, '.gitmodules')
    if (!(yield* fs.exists(file).pipe(Effect.orElseSucceed(() => false)))) return []
    const text = yield* fs.readFileString(file).pipe(Effect.orElseSucceed(() => ''))
    return text
      .split('\n')
      .map(line => line.trim())
      .filter(line => line.startsWith('path ='))
      .map(line => line.slice('path ='.length).trim())
      .filter(entry => entry.length > 0)
  })

const uniqueName = (taken: Set<string>, wanted: string): string => {
  const base = wanted.replace(/[^A-Za-z0-9._-]+/gu, '-').replace(/^-+|-+$/gu, '') || 'repo'
  let name = base
  let suffix = 2
  while (taken.has(name)) {
    name = `${base}-${suffix}`
    suffix += 1
  }
  taken.add(name)
  return name
}

/** The name a project repo gets in a workspace: the folder's own name, made path-safe and unique. */
const nameFor = (path: Path.Path, repository: string): string => path.basename(repository)

/**
 * Resolves a project into the set of repositories a thread workspace branches. A single repository (the default) is one
 * entry and costs one filesystem check per level; multi-repo projects are explicit:
 *
 * 1. a `.code-workspace` file (a path, or the only one in a folder): its `folders`, repositories only;
 * 2. a git repository with submodules: the superproject and each submodule;
 * 3. a folder of repositories: every immediate child that is a repository root;
 * 4. otherwise a single repository, or the repository the path is inside.
 *
 * Nothing is read from a repository's content beyond `.gitmodules` and the workspace file, so a single-repo project pays
 * one `exists` per path segment and no child process.
 */
export const resolveProject = (deps: ProjectDeps, input: string): Effect.Effect<ResolvedProject, WorkspaceProjectNotFound> =>
  Effect.gen(function* () {
    const { fs, path } = deps
    const target = path.resolve(input)
    const notFound = (why: string) =>
      new WorkspaceProjectNotFound({
        project: target,
        hint: `${why} Pass the folder of a repository, a folder of repositories, a .code-workspace file, or a git repository with submodules.`,
      })
    const info = yield* fs.stat(target).pipe(Effect.option)
    if (info._tag === 'None') return yield* notFound(`${target} does not exist.`)

    if (info.value.type === 'File') {
      if (!target.endsWith('.code-workspace')) return yield* notFound(`${target} is a file, and only a .code-workspace file names a project.`)
      return yield* fromCodeWorkspace(deps, target)
    }

    const own = yield* repoVcs(deps, target)
    if (own === 'jj') return { root: target, kind: 'single', source: 'repo', repos: [singleRepo(path, target, 'jj', target)], skipped: [] }
    if (own === 'git') {
      const submodules = yield* submodulePaths(deps, target)
      if (submodules.length === 0) return { root: target, kind: 'single', source: 'repo', repos: [singleRepo(path, target, 'git', target)], skipped: [] }
      const taken = new Set<string>()
      const superName = uniqueName(taken, nameFor(path, target))
      const repos: Array<ResolvedRepo> = [
        { name: superName, project: target, vcs: 'git', role: 'member', base: null },
        ...submodules.flatMap<ResolvedRepo>(sub => {
          const project = path.join(target, sub)
          return [{ name: uniqueName(taken, sub.replaceAll('/', '-')), project, vcs: 'git', role: 'submodule', base: null, from: superName, relative: sub }]
        }),
      ]
      return { root: target, kind: 'multi', source: 'submodules', repos, skipped: [] }
    }

    const enclosing = yield* enclosingRepo(deps, target)
    if (enclosing !== undefined) {
      // Today a path inside a repository creates its workspace from that path; keep it byte-for-byte.
      return { root: target, kind: 'single', source: 'repo', repos: [singleRepo(path, target, enclosing.vcs, target)], skipped: [] }
    }

    const entries = yield* fs.readDirectory(target).pipe(Effect.mapError(() => notFound(`${target} cannot be read as a folder.`)))
    const taken = new Set<string>()
    const repos: Array<ResolvedRepo> = []
    // oxlint-disable-next-line effect-antislop/no-sequential-effect-yield-in-loop -- names are deduplicated in the order the entries are read
    for (const entry of entries.filter(entry => !entry.startsWith('.') && entry !== 'node_modules').sort()) {
      const child = path.join(target, entry)
      if (!(yield* isDirectory(deps, child))) continue
      const vcs = yield* repoVcs(deps, child)
      if (vcs === undefined) continue
      repos.push({ name: uniqueName(taken, entry), project: child, vcs, role: 'member', base: null })
    }
    if (repos.length > 0) return { root: target, kind: 'multi', source: 'folder', repos, skipped: [] }

    const workspaces = entries.filter(entry => entry.endsWith('.code-workspace')).sort()
    const only = workspaces.length === 1 ? workspaces[0] : undefined
    if (only !== undefined) return yield* fromCodeWorkspace(deps, path.join(target, only))

    return yield* notFound(`${target} is not a repository, holds no repositories, and has no .code-workspace file.`)
  })

const singleRepo = (path: Path.Path, project: string, vcs: Vcs, root: string): ResolvedRepo => ({
  name: nameFor(path, root),
  project,
  vcs,
  role: 'member',
  base: null,
})

/** A `.code-workspace` project: each folder that is a repository joins the set; the others are reported as skipped. */
const fromCodeWorkspace = (deps: ProjectDeps, file: string): Effect.Effect<ResolvedProject, WorkspaceProjectNotFound> =>
  Effect.gen(function* () {
    const { path } = deps
    const folders = yield* parseCodeWorkspace(deps, file)
    const root = path.dirname(file)
    const taken = new Set<string>()
    const repos: Array<ResolvedRepo> = []
    const skipped: Array<string> = []
    // oxlint-disable-next-line effect-antislop/no-sequential-effect-yield-in-loop -- names are deduplicated in the order the folders are declared
    for (const folder of folders) {
      const project = path.resolve(root, folder.path)
      if (!(yield* isDirectory(deps, project))) {
        skipped.push(folder.path)
        continue
      }
      const vcs = yield* repoVcs(deps, project)
      if (vcs === undefined) {
        skipped.push(folder.path)
        continue
      }
      repos.push({ name: uniqueName(taken, folder.name ?? nameFor(path, project)), project, vcs, role: 'member', base: null })
    }
    if (repos.length === 0)
      return yield* new WorkspaceProjectNotFound({
        project: file,
        hint: 'None of its `folders` is a repository. Point each folder at a jj or git repository root, or pass the folder that holds the repositories.',
      })
    // A .code-workspace file always names an explicit set, even with one folder: the workspace root holds the worktrees.
    return { root, kind: 'multi', source: 'code-workspace', repos, skipped }
  })

/** The resolved project as the contract's value: `null` base means the configured base applies. */
export const projectValue = (project: ResolvedProject): typeof Project.Type => ({
  root: project.root,
  kind: project.kind,
  source: project.source,
  repos: project.repos.map(repo => ({ name: repo.name, project: repo.project, vcs: repo.vcs, role: repo.role, base: repo.base })),
  skipped: [...project.skipped],
})
