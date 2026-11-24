import { contribute, CurrentInvocation, type Contribution, type InvokeError, Kernel } from '@maocode/kernel'
import { messagesSend, threadsArchive, threadsCreate, ThreadsStorageFailure } from '@maocode/threads/contracts'
import { workspaceRoot } from '@maocode/tools-core/contracts'
import { Clock, Effect, type FileSystem, Option, type Path } from 'effect'
import type { ChildProcessSpawner } from 'effect/process'
import {
  JjCommandFailed,
  WorkspaceStorageFailure,
  type Revision,
  WorkspaceExists,
  WorkspaceHasChanges,
  WorkspaceIoFailure,
  WorkspaceMissingDirectory,
  WorkspaceProjectNotFound,
  workspacesCreate,
  workspacesDiff,
  workspacesGet,
  workspacesIntegrate,
  workspacesList,
  WorkspaceRecipeInvalid,
  workspacesRecipe,
  workspacesRemove,
  workspacesRevision,
  workspacesSnapshot,
  workspacesStatus,
  type Workspace,
  type WorkspaceCreateError,
} from './contracts.ts'
import type { Jj } from './jj.ts'
import { WorkspaceRecipes, type RecipeDefinition } from './recipe.ts'
import { runSetupCommands } from './provision.ts'
import type { RecipeStore, WorkspaceStore } from './store.ts'

export interface AutoWorkspace {
  /** Absolute path of the JJ repository new threads get a workspace in. */
  readonly projectRoot: string
  /** Revision the workspace branches from; defaults to the plugin's `base`. */
  readonly base?: string
  /**
   * Decides per call instead of always: `{}` when `threads.create` runs (the project and installation setting), `{ thread }`
   * before a message is posted to a thread that has no workspace yet (that thread's own setting). Without it every new
   * thread gets one.
   */
  readonly when?: (scope: { readonly thread?: string }) => Effect.Effect<boolean, never, Kernel>
}

export interface WorkspaceDependencies {
  readonly store: WorkspaceStore
  readonly recipes: RecipeStore
  readonly jj: Jj
  /** Provided by the plugin setup, so a setup command spawns without asking the kernel for another service. */
  readonly spawner: ChildProcessSpawner.ChildProcessSpawner['Service']
  readonly fs: FileSystem.FileSystem
  readonly path: Path.Path
  /** Revision a new workspace branches from unless the caller names one. */
  readonly base: string
  /** Where `thread-<id>` directories go; `undefined` means `<project>/../<project name>-threads`. */
  readonly workspacesDirectory: string | undefined
  /** When set, `threads.create` provisions the thread's workspace; `undefined` keeps creation explicit. */
  readonly autoWorkspace: AutoWorkspace | undefined
  /** A setup command still running after this long is killed. Default 10 min. */
  readonly setupTimeoutMs: number
}

const sanitize = (thread: string): string => {
  const cleaned = thread.replace(/[^A-Za-z0-9._-]+/gu, '-').replace(/^-+|-+$/gu, '')
  return cleaned.length > 0 ? cleaned : 'anonymous'
}

type ProvisionError = WorkspaceCreateError | InvokeError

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
export const workspaceContributions = ({
  store,
  recipes,
  jj,
  spawner,
  fs,
  path,
  base,
  workspacesDirectory,
  autoWorkspace,
  setupTimeoutMs,
}: WorkspaceDependencies): ReadonlyArray<Contribution> => {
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

  /** Why provisioning failed, in one readable clause; the failing operation's error keeps the recovery hint. */
  const reasonOf = (error: ProvisionError): string => {
    switch (error._tag) {
      case 'WorkspaceExists':
        return `the thread already has a workspace at ${error.path}`
      case 'WorkspaceProjectNotFound':
        return `${error.project} is not a JJ repository`
      case 'WorkspaceStorageFailure':
        return error.message
      case 'WorkspaceIoFailure':
        return `${error.path}: ${error.message}`
      case 'JjCommandFailed':
        return `jj ${error.command} failed (exit ${error.exitCode}): ${error.stderr.trim()}`
      case 'WorkspaceRecipeInvalid':
        return `${error.file ?? 'the recipe'}: ${error.problem}`
      case 'WorkspaceSetupFailed':
        return `setup command \`${error.command}\` exited ${error.exitCode}${error.output.trim() === '' ? '' : `: ${error.output.trim().split('\n').slice(-3).join(' | ')}`}`
      default:
        return error._tag
    }
  }

  const hintOf = (error: ProvisionError): string =>
    'hint' in error && error.hint !== undefined
      ? error.hint
      : 'Inspect the repository with `jj workspace list` and `jj status`, then call workspaces.create for the thread.'

  /** Tracked paths as the project's repository root sees them, so a copy glob never overwrites a versioned file. */
  const trackedFiles = (project: string) =>
    Effect.gen(function* () {
      const root = yield* jj.root({ cwd: project })
      const files = yield* jj.files('@', { cwd: project })
      return { root, tracked: new Set(files) }
    })

  interface CopyPlan {
    readonly root: string | undefined
    readonly files: ReadonlyArray<string>
  }

  interface RecipePlan {
    readonly definition: RecipeDefinition
    readonly source: string | undefined
    readonly slot: number
    /** Repository root the copy globs resolve against; `undefined` when there is nothing to copy. */
    readonly root: string | undefined
    /** Paths relative to `root` that creation will copy. */
    readonly files: ReadonlyArray<string>
  }

  /**
   * What creating a workspace will provision: the project's recipe, the lowest free slot, and the untracked files its
   * copy globs match. Shared by `workspaces.create` and `workspaces.recipe`, so a preview and the real run agree.
   */
  const planRecipe = (project: string): Effect.Effect<RecipePlan, WorkspaceRecipeInvalid | WorkspaceIoFailure | WorkspaceStorageFailure | JjCommandFailed> =>
    Effect.gen(function* () {
      const loaded = yield* WorkspaceRecipes.load({ fs, path, project })
      const slot = WorkspaceRecipes.nextSlot(yield* recipes.usedSlots(project))
      // With nothing to copy there is no reason to spawn two `jj` commands: a plain create stays as fast as before.
      const copy: CopyPlan =
        loaded.definition.copy.length === 0
          ? { root: undefined, files: [] }
          : yield* Effect.gen(function* () {
              const { root, tracked } = yield* trackedFiles(project)
              return { root, files: yield* WorkspaceRecipes.matchCopy({ fs, path, project: root, patterns: loaded.definition.copy, tracked }) }
            })
      return { definition: loaded.definition, source: loaded.source, slot, root: copy.root, files: copy.files }
    })

  /** Discards a workspace whose provisioning failed: forget it in JJ, delete the folder, drop the records. */
  const discard = (workspace: Workspace) =>
    Effect.gen(function* () {
      yield* jj.text(['workspace', 'forget', workspace.name], { cwd: workspace.project }).pipe(Effect.ignore)
      yield* fs.remove(workspace.path, { recursive: true, force: true }).pipe(Effect.ignore)
      yield* store.remove(workspace.thread).pipe(Effect.ignore)
      yield* recipes.remove(workspace.thread).pipe(Effect.ignore)
    })

  /**
   * Everything after `jj workspace add`: copy the recipe's untracked files, export the ports, run setup, then record the
   * slot. A failure at any step discards the workspace, so the caller either gets a ready workspace or an error with
   * nothing left behind.
   */
  const provision = (workspace: Workspace, plan: RecipePlan) =>
    Effect.gen(function* () {
      const environment = WorkspaceRecipes.environment({
        definition: plan.definition,
        slot: plan.slot,
        workspacePath: workspace.path,
        thread: workspace.thread,
      })
      yield* WorkspaceRecipes.copyInto({ fs, path, project: yield* jj.root({ cwd: workspace.project }), workspacePath: workspace.path, files: plan.files })
      yield* runSetupCommands({
        spawner,
        thread: workspace.thread,
        commands: plan.definition.setup,
        cwd: workspace.path,
        environment,
        timeoutMs: setupTimeoutMs,
      })
      yield* recipes.insert({
        thread: workspace.thread,
        project: workspace.project,
        slot: plan.slot,
        definition: plan.definition,
        files: plan.files,
        createdAt: yield* Clock.currentTimeMillis,
      })
      return { ...workspace, slot: plan.slot, definition: plan.definition, files: plan.files }
    }).pipe(Effect.tapError(() => discard(workspace)))

  /**
   * Compensation for `threads.create`: the thread is stored but its workspace is not, so archive the half-created thread
   * and fail through the only error channel `threads.create` has, with the JJ failure and the way back.
   */
  const compensateAutoWorkspace = (error: ProvisionError, thread: string) =>
    Effect.gen(function* () {
      const kernel = yield* Kernel
      const hint = hintOf(error)
      const archived = yield* kernel.invoke(threadsArchive, { thread }).pipe(
        Effect.as(true),
        Effect.catch(archiveError =>
          Effect.logWarning(`auto workspace: thread ${thread} could not be archived after its workspace failed`, archiveError).pipe(Effect.as(false)),
        ),
      )
      return yield* new ThreadsStorageFailure({
        message: `the thread was created but its JJ workspace could not be: ${reasonOf(error)}`,
        hint: archived
          ? `Thread ${thread} was archived. Fix the JJ repository (${hint}), then unarchive it (threads.unarchive) and call workspaces.create, or create a new thread without autoWorkspace.`
          : `Thread ${thread} could not be archived either. Inspect it with threads.get, fix the JJ repository (${hint}), then call workspaces.create for it.`,
      })
    })

  return [
    // Opt-in: a thread created with autoWorkspace gets its workspace in the same call, and an archived thread when that
    // fails, so no caller keeps working in the project root believing it is isolated.
    ...(autoWorkspace === undefined
      ? []
      : [
          contribute(threadsCreate).around({
            name: 'auto-workspace',
            band: 'policy',
            wrap: next => input =>
              Effect.gen(function* () {
                const thread = yield* next(input)
                if (autoWorkspace.when !== undefined && !(yield* autoWorkspace.when({}))) return thread
                const kernel = yield* Kernel
                const request =
                  autoWorkspace.base === undefined
                    ? { thread: thread.id, project: autoWorkspace.projectRoot }
                    : { thread: thread.id, project: autoWorkspace.projectRoot, base: autoWorkspace.base }
                yield* kernel.invoke(workspacesCreate, request).pipe(Effect.catch(error => compensateAutoWorkspace(error, thread.id)))
                return thread
              }),
          }),
        ]),
    // A thread whose own settings turn autoWorkspace on gets its workspace before the first message lands in it.
    ...(autoWorkspace?.when === undefined
      ? []
      : [
          contribute(messagesSend).around({
            name: 'thread-auto-workspace',
            band: 'policy',
            wrap: next => input =>
              Effect.gen(function* () {
                const when = autoWorkspace.when
                if (when === undefined || Option.isSome(yield* store.find(input.thread).pipe(Effect.orDie)) || !(yield* when({ thread: input.thread })))
                  return yield* next(input)
                const kernel = yield* Kernel
                const request =
                  autoWorkspace.base === undefined
                    ? { thread: input.thread, project: autoWorkspace.projectRoot }
                    : { thread: input.thread, project: autoWorkspace.projectRoot, base: autoWorkspace.base }
                yield* kernel.invoke(workspacesCreate, request).pipe(
                  Effect.catch(error =>
                    Effect.fail(
                      new ThreadsStorageFailure({
                        message: `the thread asks for its own JJ workspace, which could not be created: ${reasonOf(error)}`,
                        hint: `Fix the JJ repository (${hintOf(error)}), or turn it off with \`mao config unset workspace.autoWorkspace --thread ${input.thread}\`, then send again.`,
                      }),
                    ),
                  ),
                )
                return yield* next(input)
              }),
          }),
        ]),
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
          // The recipe is read before JJ runs, so a broken `.maocode/workspace.json` fails without leaving a workspace.
          const plan = yield* planRecipe(project)
          yield* fs.makeDirectory(path.dirname(directory), { recursive: true }).pipe(Effect.mapError(ioFailure(directory)))
          // JJ creates the destination itself and only needs its parent to exist.
          yield* jj.text(['workspace', 'add', directory, '--name', name, '-r', from], { cwd: project })
          const workspace = yield* store.insert({
            thread: input.thread,
            project,
            name,
            path: directory,
            base: from,
            createdAt: yield* Clock.currentTimeMillis,
          })
          yield* provision(workspace, plan)
          return workspace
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

    contribute(workspacesRevision).impl({
      name: 'jj',
      strength: 'default',
      run: input =>
        Effect.gen(function* () {
          const workspace = yield* store.get(input.thread)
          yield* requireDirectory(workspace)
          // Snapshots first: the file tools write without telling JJ, so without it the commit id is the one before the
          // turn's edits (plugins/agent-loop/test/workspace-revision.system.test.ts). Measured +10 to 40 ms on this repository.
          const line = yield* jj.text(['log', '--no-graph', '-r', '@', '-T', String.raw`change_id ++ "\t" ++ commit_id`], {
            cwd: workspace.path,
          })
          const [changeId = '', commitId = ''] = line.split('\t')
          return { changeId, commitId }
        }),
    }),

    contribute(workspacesDiff).impl({
      name: 'jj',
      strength: 'default',
      run: input =>
        Effect.gen(function* () {
          const workspace = yield* store.get(input.thread)
          yield* requireDirectory(workspace)
          const output = yield* jj.text(['diff', '--git', '--from', workspace.base, '--to', '@'], { cwd: workspace.path })
          // The JJ runner keeps the last 64 KiB of a larger output: drop the partial file at its head.
          const clipped = output.startsWith('… (')
          const full = clipped ? output.slice(Math.max(0, output.indexOf('\ndiff --git ') + 1)) : output
          const maxBytes = input.maxBytes ?? 60_000
          if (full.length <= maxBytes) return { thread: workspace.thread, base: workspace.base, patch: full, truncated: clipped }
          // Cut at the last file header that fits, so every file kept is whole.
          const cut = full.lastIndexOf('\ndiff --git ', maxBytes)
          return { thread: workspace.thread, base: workspace.base, patch: cut <= 0 ? '' : full.slice(0, cut), truncated: true }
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
          const description = input.description
          if (description !== undefined)
            yield* Effect.forEach(
              pending.filter(revision => !revision.empty && revision.description.trim() === ''),
              revision => jj.text(['describe', '-r', revision.changeId, '-m', description], { cwd: workspace.path }),
              { discard: true },
            )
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
          // The slot goes with the workspace: the next one of this project may reuse it.
          yield* recipes.remove(workspace.thread)
          return { thread: workspace.thread, name: workspace.name, path: workspace.path }
        }),
    }),

    contribute(workspacesRecipe).impl({
      name: 'recipe',
      strength: 'default',
      run: input =>
        Effect.gen(function* () {
          const existing = yield* store.find(input.thread)
          const recorded = yield* recipes.find(input.thread)
          const project = Option.isSome(existing) ? existing.value.project : input.project === undefined ? undefined : path.resolve(input.project)
          if (project === undefined)
            return yield* Effect.fail(
              new WorkspaceProjectNotFound({
                project: '(none)',
                hint: 'This thread has no workspace yet, so pass `project` (the absolute path of its JJ repository) to see the recipe that creating one would apply.',
              }),
            )
          if (input.project !== undefined && !(yield* directoryExists(project)))
            return yield* Effect.fail(
              new WorkspaceProjectNotFound({
                project,
                hint: 'Pass `project` as the absolute path of a JJ repository (a directory that contains `.jj`, or a folder inside one).',
              }),
            )
          // A recorded workspace reports what creation really did; a preview reports what it would do.
          if (Option.isSome(recorded) && Option.isSome(existing)) {
            const stored = recorded.value
            const workspace = existing.value
            return {
              thread: stored.thread,
              project: stored.project,
              workspace: workspace.path,
              slot: stored.slot,
              source: (yield* WorkspaceRecipes.load({ fs, path, project: stored.project })).source ?? null,
              setup: stored.definition.setup,
              copy: stored.definition.copy,
              ports: WorkspaceRecipes.resolvedPorts(stored.definition.ports, stored.slot),
              environment: WorkspaceRecipes.environment({
                definition: stored.definition,
                slot: stored.slot,
                workspacePath: workspace.path,
                thread: stored.thread,
              }),
              files: stored.files,
              applied: true,
            }
          }
          const plan = yield* planRecipe(project)
          return {
            thread: input.thread,
            project,
            workspace: Option.isSome(existing) ? existing.value.path : null,
            slot: plan.slot,
            source: plan.source ?? null,
            setup: plan.definition.setup,
            copy: plan.definition.copy,
            ports: WorkspaceRecipes.resolvedPorts(plan.definition.ports, plan.slot),
            environment: WorkspaceRecipes.environment({
              definition: plan.definition,
              slot: plan.slot,
              workspacePath: Option.isSome(existing) ? existing.value.path : '',
              thread: input.thread,
            }),
            files: plan.files,
            applied: false,
          }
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
            // installation root would write this thread's files into the project checkout. For the same reason a
            // recorded workspace whose folder is gone stays the root: the file and shell tools then refuse with a
            // recovery hint instead of editing the project.
            const workspace = yield* store.find(thread).pipe(Effect.orDie)
            if (Option.isSome(workspace)) return { root: workspace.value.path }
          }
          if (Option.isNone(previous))
            return yield* Effect.die(new Error('workspace.root: no JJ workspace for this thread and no installation default is registered'))
          return yield* previous.value(input)
        }),
    }),
  ]
}
