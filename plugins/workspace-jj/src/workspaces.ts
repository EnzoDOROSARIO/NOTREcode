import { contribute, CurrentInvocation, type Contribution } from '@maocode/kernel'
import { workspaceRoot } from '@maocode/tools-core/contracts'
import { Clock, Effect, type FileSystem, Option, type Path } from 'effect'
import {
  JjCommandFailed,
  type Revision,
  WorkspaceExists,
  WorkspaceHasChanges,
  WorkspaceIoFailure,
  WorkspaceMissingDirectory,
  WorkspaceRemoveNotConfirmed,
  WorkspaceProjectNotFound,
  workspacesCreate,
  workspacesGet,
  workspacesIntegrate,
  workspacesList,
  workspacesRemove,
  workspacesSnapshot,
  workspacesStatus,
  type Workspace,
} from './contracts.ts'
import type { Jj } from './jj.ts'
import type { WorkspaceStore } from './store.ts'

export interface WorkspaceDependencies {
  readonly store: WorkspaceStore
  readonly jj: Jj
  readonly fs: FileSystem.FileSystem
  readonly path: Path.Path
  /** Revision a new workspace branches from unless the caller names one. */
  readonly base: string
  /** Where `thread-<id>` directories go; `undefined` means `<project>/../<project name>-threads`. */
  readonly workspacesDirectory: string | undefined
}

const sanitize = (thread: string): string => {
  const cleaned = thread.replace(/[^A-Za-z0-9._-]+/gu, '-').replace(/^-+|-+$/gu, '')
  return cleaned.length > 0 ? cleaned : 'anonymous'
}

/** A JJ workspace name is also a directory name, so the thread id is reduced to path-safe characters. */
const workspaceName = (thread: string): string => `thread-${sanitize(thread)}`

const missingDirectory = (workspace: Workspace) =>
  new WorkspaceMissingDirectory({
    thread: workspace.thread,
    path: workspace.path,
    hint: 'The recorded folder is gone. `workspaces.remove` with `force: true` forgets the workspace, then `workspaces.create` starts a new one.',
  })

/**
 * Per-thread JJ workspaces as kernel operations, plus the `workspace.root` implementation that points the file and
 * shell tools at the calling thread's workspace. Every JJ call runs in the directory it applies to, never in the
 * host's own working directory.
 */
export const workspaceContributions = ({ store, jj, fs, path, base, workspacesDirectory }: WorkspaceDependencies): ReadonlyArray<Contribution> => {
  const directoryOf = (project: string, name: string, explicit: string | undefined): string => {
    if (explicit !== undefined) return path.resolve(explicit)
    const parent = workspacesDirectory === undefined ? path.join(path.dirname(project), `${path.basename(project)}-threads`) : path.resolve(workspacesDirectory)
    return path.join(parent, name)
  }

  // An unreadable folder is treated as missing: the recovery is the same (`workspaces.remove` with `force: true`).
  const directoryExists = (target: string) => fs.exists(target).pipe(Effect.orElseSucceed(() => false))

  const requireDirectory = (workspace: Workspace) =>
    Effect.flatMap(directoryExists(workspace.path), exists => (exists ? Effect.void : Effect.fail(missingDirectory(workspace))))

  /** The workspace's own non-empty revisions above its base, working-copy edits included. */
  const pendingRevisions = (workspace: Workspace): Effect.Effect<ReadonlyArray<Revision>, JjCommandFailed> =>
    Effect.map(revisionsAbove(workspace), revisions => revisions.filter(revision => !revision.empty))

  const ioFailure = (target: string) => (error: { readonly message: string }) =>
    new WorkspaceIoFailure({
      path: target,
      message: error.message,
      hint: 'Check that the parent directory is writable and that no process holds a file open inside the workspace.',
    })

  /** The JJ revisions above the workspace's base in JJ's log order (newest first); empty revisions included. */
  const revisionsAbove = (workspace: Workspace): Effect.Effect<ReadonlyArray<Revision>, JjCommandFailed> =>
    jj.log(`(${workspace.base})..@`, { cwd: workspace.path })

  return [
    contribute(workspacesCreate).impl({
      name: 'jj',
      strength: 'default',
      run: input =>
        Effect.gen(function* () {
          const project = path.resolve(input.project)
          const name = workspaceName(input.thread)
          const directory = directoryOf(project, name, input.directory)
          const from = input.base ?? base
          const existing = yield* store.find(input.thread)
          if (Option.isSome(existing))
            return yield* new WorkspaceExists({
              thread: input.thread,
              path: existing.value.path,
              hint: 'This thread already has a workspace; `workspaces.get` shows it. Remove it with `workspaces.remove` before creating another.',
            })
          if (!(yield* directoryExists(project)))
            return yield* new WorkspaceProjectNotFound({
              project,
              hint: 'Pass `project` as the absolute path of a JJ repository (a directory that contains `.jj`, or a folder inside one).',
            })
          yield* fs.makeDirectory(path.dirname(directory), { recursive: true }).pipe(Effect.mapError(ioFailure(directory)))
          // JJ creates the destination itself and only needs its parent to exist.
          yield* jj.text(['workspace', 'add', directory, '--name', name, '-r', from], { cwd: project })
          return yield* store.insert({
            thread: input.thread,
            project,
            name,
            path: directory,
            base: from,
            createdAt: yield* Clock.currentTimeMillis,
          })
        }),
    }),

    contribute(workspacesGet).impl({ name: 'sqlite', strength: 'default', run: input => store.get(input.thread) }),

    contribute(workspacesList).impl({ name: 'sqlite', strength: 'default', run: input => store.list(input.project) }),

    contribute(workspacesStatus).impl({
      name: 'jj',
      strength: 'default',
      run: input =>
        Effect.gen(function* () {
          const workspace = yield* store.get(input.thread)
          yield* requireDirectory(workspace)
          const status = yield* jj.text(['status'], { cwd: workspace.path })
          return { workspace, status, revisions: yield* revisionsAbove(workspace) }
        }),
    }),

    contribute(workspacesSnapshot).impl({
      name: 'jj',
      strength: 'default',
      run: input =>
        Effect.gen(function* () {
          const workspace = yield* store.get(input.thread)
          yield* requireDirectory(workspace)
          const [current] = yield* jj.log('@', { cwd: workspace.path })
          if (current === undefined) return yield* Effect.die(new Error('jj log -r @ returned no revision for an existing workspace'))
          // The change id survives the describe, so the described revision is exactly what was just recorded.
          yield* jj.text(['describe', '-m', input.message], { cwd: workspace.path })
          yield* jj.text(['new'], { cwd: workspace.path })
          return { changeId: current.changeId, description: input.message }
        }),
    }),

    contribute(workspacesIntegrate).impl({
      name: 'jj',
      strength: 'default',
      run: input =>
        Effect.gen(function* () {
          const workspace = yield* store.get(input.thread)
          yield* requireDirectory(workspace)
          const head = yield* jj.changeId('@', { cwd: workspace.path })
          const range = `(${workspace.base})..(${head})`
          const pending = yield* jj.log(range, { cwd: workspace.path })
          if (!pending.some(revision => !revision.empty)) {
            return {
              thread: workspace.thread,
              base: workspace.base,
              revisions: [],
              conflicts: [],
              baseAdvanced: false,
              upToDate: true,
              note: 'The workspace has no changes above its base; nothing to integrate.',
            }
          }
          // `-s` moves the oldest thread revision and everything above it onto the base; it never pushes.
          yield* jj.text(['rebase', '-s', `roots(${range})`, '-d', workspace.base], { cwd: workspace.project })
          const revisions = yield* jj.log(range, { cwd: workspace.project })
          const conflicts = yield* jj.log('conflicts()', { cwd: workspace.project })
          const none = { thread: workspace.thread, base: workspace.base, revisions, conflicts, baseAdvanced: false, upToDate: false }
          if (conflicts.length > 0)
            return {
              ...none,
              note: 'The rebase left conflicts. Resolve them in the thread workspace (`jj status`, `jj resolve`), then run `workspaces.integrate` again; the base bookmark was not moved.',
            }
          const bookmarks = (yield* jj.text(['bookmark', 'list', '-T', 'name ++ "\n"'], { cwd: workspace.project }))
            .split('\n')
            .map(line => line.trim())
            .filter(line => line.length > 0)
          if (!bookmarks.includes(workspace.base))
            return {
              ...none,
              note: `\`${workspace.base}\` is not a local bookmark, so only the rebase ran. Create the bookmark (\`jj bookmark create ${workspace.base} -r <revision>\`) or use a base that is a bookmark, then integrate again.`,
            }
          yield* jj.text(['bookmark', 'set', workspace.base, '-r', head], { cwd: workspace.project })
          return { ...none, baseAdvanced: true, note: null }
        }),
    }),

    contribute(workspacesRemove).impl({
      name: 'jj',
      strength: 'default',
      run: input =>
        Effect.gen(function* () {
          if (input.confirm !== true)
            return yield* new WorkspaceRemoveNotConfirmed({
              thread: input.thread,
              hint: 'Forgetting a workspace and deleting its folder is not reversible here; call `workspaces.remove` with `confirm: true` when you mean it.',
            })
          const workspace = yield* store.get(input.thread)
          const exists = yield* directoryExists(workspace.path)
          if (!exists && input.force !== true) return yield* Effect.fail(missingDirectory(workspace))
          if (exists && input.force !== true) {
            const pending = yield* pendingRevisions(workspace)
            if (pending.length > 0)
              return yield* new WorkspaceHasChanges({
                thread: workspace.thread,
                path: workspace.path,
                changed: pending.map(revision => `${revision.changeId} ${revision.description}`.trim()),
                hint: 'Integrate the work first with `workspaces.integrate`, or pass `force: true` to discard it.',
              })
          }
          // Forgetting first unregisters the git worktree JJ may have created; the folder is then ours to delete.
          yield* jj.text(['workspace', 'forget', workspace.name], { cwd: workspace.project })
          if (exists) yield* fs.remove(workspace.path, { recursive: true, force: true }).pipe(Effect.mapError(ioFailure(workspace.path)))
          yield* store.remove(workspace.thread)
          return { thread: workspace.thread, name: workspace.name, path: workspace.path }
        }),
    }),

    contribute(workspaceRoot).impl({
      name: 'thread-workspace',
      strength: 'normal',
      run: (input, previous) =>
        Effect.gen(function* () {
          const thread = (yield* CurrentInvocation).scope.thread
          if (thread !== undefined) {
            // Storage failures are defects here: `workspace.root` has no error channel, and silently falling back to the
            // installation root would write this thread's files into another thread's checkout.
            const workspace = yield* store.find(thread).pipe(Effect.orDie)
            if (Option.isSome(workspace) && (yield* directoryExists(workspace.value.path))) return { root: workspace.value.path }
          }
          if (Option.isNone(previous))
            return yield* Effect.die(new Error('workspace.root: no JJ workspace for this thread and no installation default is registered'))
          return yield* previous.value(input)
        }),
    }),
  ]
}
