import { defineOperation } from '@maocode/kernel'
import { Schema } from 'effect'

const mutates = 'Mutates the project repository: runs only when the user asked for this change.'

const ThreadId = Schema.String.annotate({ description: 'The thread this workspace is isolated for.' })
const RevisionName = Schema.Trimmed.check(Schema.isNonEmpty())
const SnapshotMessage = Schema.Trimmed.check(Schema.isNonEmpty(), Schema.isMaxLength(2000))

/** One thread workspace as recorded when it was created. `thread` scopes the tools that run inside it. */
export const Workspace = Schema.Struct({
  thread: Schema.String,
  /** Absolute path of the project repository the workspace was added from. */
  project: Schema.String,
  /** The JJ workspace name: `thread-<id>`. */
  name: Schema.String,
  /** Absolute path of the workspace directory. */
  path: Schema.String,
  /** The revision the workspace branched from (`workspaces.snapshot` and `workspaces.integrate` name it). */
  base: Schema.String,
  createdAt: Schema.Number,
})
export type Workspace = typeof Workspace.Type

export const Revision = Schema.Struct({
  changeId: Schema.String,
  commitId: Schema.String,
  description: Schema.String,
  conflicted: Schema.Boolean,
  /** No content change against its parent: a fresh working copy or a description-only edit. */
  empty: Schema.Boolean,
})
export type Revision = typeof Revision.Type

export class JjCommandFailed extends Schema.TaggedError<JjCommandFailed>()('JjCommandFailed', {
  command: Schema.String,
  /** `-1` when JJ never ran (spawn failure or timeout); otherwise its exit code. */
  exitCode: Schema.Int,
  stderr: Schema.String,
  hint: Schema.String,
}) {}

export class WorkspaceNotFound extends Schema.TaggedError<WorkspaceNotFound>()('WorkspaceNotFound', {
  thread: Schema.String,
  hint: Schema.String,
}) {}

export class WorkspaceExists extends Schema.TaggedError<WorkspaceExists>()('WorkspaceExists', {
  thread: Schema.String,
  path: Schema.String,
  hint: Schema.String,
}) {}

/** A workspace is recorded but its directory is gone (deleted by hand, or the disk moved). */
export class WorkspaceMissingDirectory extends Schema.TaggedError<WorkspaceMissingDirectory>()('WorkspaceMissingDirectory', {
  thread: Schema.String,
  path: Schema.String,
  hint: Schema.String,
}) {}

export class WorkspaceProjectNotFound extends Schema.TaggedError<WorkspaceProjectNotFound>()('WorkspaceProjectNotFound', {
  project: Schema.String,
  hint: Schema.String,
}) {}

/** Removal is refused while the workspace still holds work that no base bookmark contains. */
export class WorkspaceHasChanges extends Schema.TaggedError<WorkspaceHasChanges>()('WorkspaceHasChanges', {
  thread: Schema.String,
  path: Schema.String,
  /** The unintegrated revisions, as `changeId description`. */
  changed: Schema.Array(Schema.String),
  hint: Schema.String,
}) {}

export class WorkspaceStorageFailure extends Schema.TaggedError<WorkspaceStorageFailure>()('WorkspaceStorageFailure', {
  message: Schema.String,
  hint: Schema.String,
}) {}

export class WorkspaceIoFailure extends Schema.TaggedError<WorkspaceIoFailure>()('WorkspaceIoFailure', {
  path: Schema.String,
  message: Schema.String,
  hint: Schema.String,
}) {}

/** `.maocode/workspace.json` is unreadable, not JSON, or has a key the recipe does not define. */
export class WorkspaceRecipeInvalid extends Schema.TaggedError<WorkspaceRecipeInvalid>()('WorkspaceRecipeInvalid', {
  file: Schema.NullOr(Schema.String),
  problem: Schema.String,
  hint: Schema.String,
}) {}

/** A setup command failed; the workspace was discarded, so nothing is left half provisioned. */
export class WorkspaceSetupFailed extends Schema.TaggedError<WorkspaceSetupFailed>()('WorkspaceSetupFailed', {
  thread: Schema.String,
  command: Schema.String,
  /** `-1` when the command could not start or ran past the timeout. */
  exitCode: Schema.Int,
  /** The tail of the command's combined output, so the reason is in the error itself. */
  output: Schema.String,
  hint: Schema.String,
}) {}

const CreateError = Schema.Union([
  WorkspaceExists,
  WorkspaceProjectNotFound,
  WorkspaceStorageFailure,
  WorkspaceIoFailure,
  WorkspaceRecipeInvalid,
  WorkspaceSetupFailed,
  JjCommandFailed,
])
export type WorkspaceCreateError = typeof CreateError.Type
const GetError = Schema.Union([WorkspaceNotFound, WorkspaceStorageFailure])
const CommandError = Schema.Union([WorkspaceNotFound, WorkspaceMissingDirectory, WorkspaceStorageFailure, JjCommandFailed])
const RemoveError = Schema.Union([
  WorkspaceNotFound,
  WorkspaceMissingDirectory,
  WorkspaceHasChanges,
  WorkspaceStorageFailure,
  WorkspaceIoFailure,
  JjCommandFailed,
])

export const workspacesCreate = defineOperation({
  id: 'workspaces.create',
  kind: 'mutation',
  description: `Creates a JJ workspace for a thread beside its project (\`<project>/../<project name>-threads/thread-<id>\` unless \`directory\` says otherwise), branched from \`base\`, and records it. Two threads never share one workspace. ${mutates}`,
  input: Schema.Struct({
    thread: ThreadId,
    project: Schema.String.annotate({ description: "Absolute path of the project's JJ repository (the repository root or any of its workspaces)." }),
    base: Schema.optionalKey(RevisionName).annotate({ description: "Revision the workspace starts from. Defaults to the plugin's configured base (`main`)." }),
    directory: Schema.optionalKey(Schema.String).annotate({
      description: 'Explicit workspace directory. Defaults to `<project>/../<project name>-threads/thread-<id>`.',
    }),
  }),
  output: Workspace,
  error: CreateError,
})

export const workspacesGet = defineOperation({
  id: 'workspaces.get',
  kind: 'query',
  description: "A thread's JJ workspace, if it has one.",
  input: Schema.Struct({ thread: ThreadId }),
  output: Workspace,
  error: GetError,
})

export const workspacesList = defineOperation({
  id: 'workspaces.list',
  kind: 'query',
  description: 'Every recorded thread workspace, oldest first, optionally only those of one project.',
  input: Schema.Struct({ project: Schema.optionalKey(Schema.String) }),
  output: Schema.Array(Workspace),
  error: WorkspaceStorageFailure,
})

const Status = Schema.Struct({
  workspace: Workspace,
  /** `jj status` in the workspace: working-copy description, parents and changed files. */
  status: Schema.String,
  /** Revisions above the workspace's base in JJ's log order (newest first); includes empty working-copy commits. */
  revisions: Schema.Array(Revision),
})

export const workspacesStatus = defineOperation({
  id: 'workspaces.status',
  kind: 'query',
  description: "A thread workspace's `jj status` plus the revisions it holds above its base. Read-only: it never changes the repository.",
  input: Schema.Struct({ thread: ThreadId }),
  output: Status,
  error: CommandError,
})

export const workspacesRevision = defineOperation({
  id: 'workspaces.revision',
  kind: 'query',
  description:
    "The JJ revision a thread workspace's working copy is at (`@`): full change id and commit id, as of JJ's last snapshot (it does not snapshot, so it is cheap). Run records store it per model step. Read-only.",
  input: Schema.Struct({ thread: ThreadId }),
  output: Schema.Struct({ changeId: Schema.String, commitId: Schema.String }),
  error: CommandError,
})

export const workspacesDiff = defineOperation({
  id: 'workspaces.diff',
  kind: 'query',
  description:
    'What a thread workspace changed against its base: `jj diff --git --from <base> --to @` (every revision above the base plus the working copy). Read-only. A patch over `maxBytes` (default 60000; the JJ runner keeps at most 64 KiB of output) is cut at a file boundary and `truncated` is true.',
  input: Schema.Struct({
    thread: ThreadId,
    maxBytes: Schema.optionalKey(Schema.Int.check(Schema.isBetween({ minimum: 1_000, maximum: 5_000_000 }))),
  }),
  output: Schema.Struct({ thread: Schema.String, base: Schema.String, patch: Schema.String, truncated: Schema.Boolean }),
  error: CommandError,
})

export const workspacesSnapshot = defineOperation({
  id: 'workspaces.snapshot',
  kind: 'mutation',
  description: `Describes the workspace's current change with \`message\` and starts a new empty change on top, so the described revision is what \`workspaces.integrate\` will land. ${mutates}`,
  input: Schema.Struct({ thread: ThreadId, message: SnapshotMessage }),
  output: Schema.Struct({ changeId: Schema.String, description: Schema.String }),
  error: Schema.Union([WorkspaceNotFound, WorkspaceMissingDirectory, WorkspaceStorageFailure, JjCommandFailed]),
})

export const workspacesIntegrate = defineOperation({
  id: 'workspaces.integrate',
  kind: 'mutation',
  description: `Rebases the workspace's revisions onto its base, then advances that base when it is a local bookmark and the rebase is conflict-free. Reports conflicts from \`conflicts()\` instead of advancing. Never pushes, fetches or deletes anything. ${mutates}`,
  input: Schema.Struct({
    thread: ThreadId,
    /**
     * Given to each revision being integrated that has no description yet, so the base never advances to
     * `(no description set)`. The backlog fills it with `b:<id> <title>` for an item's attempt.
     */
    description: Schema.optionalKey(Schema.NonEmptyString.check(Schema.isMaxLength(2_000))),
  }),
  output: Schema.Struct({
    thread: Schema.String,
    base: Schema.String,
    /** The workspace's revisions after the rebase, newest first (change ids are stable across it). */
    revisions: Schema.Array(Revision),
    /** Every conflicted revision in the repository after the rebase; empty means it was clean. */
    conflicts: Schema.Array(Revision),
    /** The base bookmark now points at the integrated revision. */
    baseAdvanced: Schema.Boolean,
    /** The workspace had no non-empty revision above its base, so nothing was rebased. */
    upToDate: Schema.Boolean,
    /** What to do next, or why the base was left alone. */
    note: Schema.NullOr(Schema.String),
  }),
  error: Schema.Union([WorkspaceNotFound, WorkspaceMissingDirectory, WorkspaceStorageFailure, JjCommandFailed]),
})

export const workspacesRemove = defineOperation({
  id: 'workspaces.remove',
  kind: 'mutation',
  description: `Forgets a thread workspace in JJ and deletes its directory, then drops the record. Requires \`confirm: true\`; refuses to delete a workspace that still holds unintegrated changes unless \`force: true\`. ${mutates}`,
  input: Schema.Struct({
    thread: ThreadId,
    confirm: Schema.Literal(true).annotate({ description: 'Must be true: forgetting a workspace and deleting its folder cannot be undone here.' }),
    force: Schema.optionalKey(Schema.Boolean).annotate({ description: 'Also discard unintegrated changes (and a workspace whose directory is already gone).' }),
  }),
  output: Schema.Struct({ thread: Schema.String, name: Schema.String, path: Schema.String }),
  error: RemoveError,
})

/** What a workspace recipe allocates and exports. `applied` says whether a workspace was provisioned with it. */
export const WorkspaceRecipeView = Schema.Struct({
  thread: Schema.String,
  project: Schema.String,
  /** The workspace directory, when the thread already has one. */
  workspace: Schema.NullOr(Schema.String),
  /** The project's per-workspace offset; the same slot is reused for as long as the workspace exists. */
  slot: Schema.Int,
  /** The `.maocode/workspace.json` that was read, or `null` when the defaults apply. */
  source: Schema.NullOr(Schema.String),
  setup: Schema.Array(Schema.String),
  /** Effective copy globs: the recipe's plus `.worktreeinclude` patterns. */
  copy: Schema.Array(Schema.String),
  /** Ports resolved for this slot (`base + slot`). */
  ports: Schema.Record(Schema.String, Schema.Int),
  /** Environment exported to setup commands and to processes: slot, workspace path, named ports and `PORT`. */
  environment: Schema.Record(Schema.String, Schema.String),
  /** Project files the recipe matches and copies; only untracked ones are listed. */
  files: Schema.Array(Schema.String),
  /** `true` when the workspace was created with this recipe (so `files` are what was copied). */
  applied: Schema.Boolean,
})
export type WorkspaceRecipeView = typeof WorkspaceRecipeView.Type

const RecipeError = Schema.Union([
  WorkspaceNotFound,
  WorkspaceProjectNotFound,
  WorkspaceRecipeInvalid,
  WorkspaceStorageFailure,
  WorkspaceIoFailure,
  JjCommandFailed,
])

export const workspacesRecipe = defineOperation({
  id: 'workspaces.recipe',
  kind: 'query',
  description:
    "The effective workspace recipe of a thread: the project's `.maocode/workspace.json` (plus `.worktreeinclude` copy patterns), the workspace's port slot with resolved ports, the environment to export to setup commands and to `processes.start`, and the untracked files the recipe copies. Works before the workspace exists when `project` is given, so a caller can inspect what creation will do. Read-only.",
  input: Schema.Struct({
    thread: ThreadId,
    /** Project repository, needed only when the thread has no workspace yet. */
    project: Schema.optionalKey(Schema.String).annotate({ description: 'Absolute path of the project repository, for a preview before workspaces.create.' }),
  }),
  output: WorkspaceRecipeView,
  error: RecipeError,
})

export const workspaceOperations = [
  workspacesCreate,
  workspacesGet,
  workspacesList,
  workspacesStatus,
  workspacesRevision,
  workspacesDiff,
  workspacesSnapshot,
  workspacesIntegrate,
  workspacesRemove,
  workspacesRecipe,
] as const
