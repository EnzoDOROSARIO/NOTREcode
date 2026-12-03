import { defineOperation } from '@maocode/kernel'
import { Schema } from 'effect'
import { GitCommandFailed, JjCommandFailed } from './command-errors.ts'

/**
 * The version-control history of one repository, for either system: the revision graph a person reads in the History
 * panel and an agent reads with `vcs.log`, the one revision `vcs.show` details, and the three writes the panel's toolbar
 * offers (`vcs.fetch`, `vcs.push`, `vcs.undo`). A `.jj` directory wins over `.git`: a colocated checkout is Jujutsu's.
 */

const mutates = 'Writes the repository: runs only when the user asked for it.'

/** The system that owns a repository root. */
export const VcsKind = Schema.Literals(['jj', 'git'])
export type VcsKind = typeof VcsKind.Type

const Root = Schema.optionalKey(
  Schema.Trimmed.check(Schema.isNonEmpty()).annotate({
    description: 'Absolute path of a repository or any folder inside it. Omit it for the thread workspace (`thread`), else this installation’s workspace root.',
  }),
)
const Thread = Schema.optionalKey(
  Schema.Trimmed.check(Schema.isNonEmpty()).annotate({ description: 'A thread whose workspace is the repository, when `root` is omitted.' }),
)

/** A revision as a caller names it: a jj revset or a git revision, never an option. */
const RevisionRef = Schema.Trimmed.check(Schema.isNonEmpty(), Schema.isMaxLength(1_000), Schema.isPattern(/^[^-]/)).annotate({
  description: 'A change id, commit id, bookmark or (jj) revset; it cannot start with `-`.',
})

/** A bookmark (jj) or a branch (git) pointing at a revision. `remote` is null for a local one. */
export const VcsRef = Schema.Struct({ name: Schema.String, remote: Schema.NullOr(Schema.String) })
export type VcsRef = typeof VcsRef.Type

/** One lane segment of a graph row: from a lane at the row's top (or node) to a lane at its bottom. */
export const VcsGraphLink = Schema.Struct({
  from: Schema.Int,
  to: Schema.Int,
  /** 0 for the trunk, 1…6 for side branches (`graph-1`…`graph-6`). */
  color: Schema.Int,
  /** The parent is outside the listed revisions: a short fading stub, not a lane. */
  terminal: Schema.Boolean,
})
export type VcsGraphLink = typeof VcsGraphLink.Type

/** Where one revision sits in the graph: its lane and the lanes entering, crossing and leaving its row. */
export const VcsGraphRow = Schema.Struct({
  lane: Schema.Int,
  color: Schema.Int,
  laneCount: Schema.Int,
  incoming: Schema.Array(VcsGraphLink),
  passing: Schema.Array(VcsGraphLink),
  outgoing: Schema.Array(VcsGraphLink),
})
export type VcsGraphRow = typeof VcsGraphRow.Type

export const VcsRevision = Schema.Struct({
  /** The jj change id; the commit id for git, which has no change ids. */
  changeId: Schema.String,
  /** The shortest unique change-id prefix (jj) or the abbreviated commit id (git). */
  shortId: Schema.String,
  commitId: Schema.String,
  /** The description's first line; empty when the revision has none. */
  description: Schema.String,
  /** No content change against its parent: a fresh working copy or a description-only edit. */
  empty: Schema.Boolean,
  author: Schema.String,
  /** Author time, epoch milliseconds. */
  timestamp: Schema.Number,
  /** Parent commit ids, first parent first. */
  parents: Schema.Array(Schema.String),
  bookmarks: Schema.Array(VcsRef),
  tags: Schema.Array(Schema.String),
  /** Workspaces (jj) or worktrees (git) whose working copy is this revision. */
  workspaces: Schema.Array(Schema.String),
  /** The working copy of the checkout the log was read in (`@`, or git's `HEAD`). */
  workingCopy: Schema.Boolean,
  conflict: Schema.Boolean,
  immutable: Schema.Boolean,
  graph: VcsGraphRow,
})
export type VcsRevision = typeof VcsRevision.Type

/** A revision the panel's chips jump to; `changeId` is null when it is not among the listed revisions. */
export const VcsLandmark = Schema.Struct({
  id: Schema.Literals(['current', 'trunk-remote', 'trunk', 'default']),
  label: Schema.String,
  changeId: Schema.NullOr(Schema.String),
})
export type VcsLandmark = typeof VcsLandmark.Type

/** The root resolved to no jj or git repository: the one next step names the path to pass. */
export class VcsRepositoryNotFound extends Schema.TaggedError<VcsRepositoryNotFound>()('VcsRepositoryNotFound', {
  path: Schema.String,
  message: Schema.String,
  hint: Schema.String,
}) {}

/** The operation has no meaning for this system (`vcs.undo` on git). */
export class VcsUnsupported extends Schema.TaggedError<VcsUnsupported>()('VcsUnsupported', {
  vcs: VcsKind,
  message: Schema.String,
  hint: Schema.String,
}) {}

const VcsError = Schema.Union([VcsRepositoryNotFound, VcsUnsupported, JjCommandFailed, GitCommandFailed])

const Located = { root: Schema.String, vcs: VcsKind }

export const vcsLog = defineOperation({
  id: 'vcs.log',
  kind: 'query',
  description:
    "The revision graph of a jj or git repository, newest first: each revision's change and commit ids, first description line, author, time, parents, bookmarks (remote ones named with their remote), tags, the workspaces whose working copy it is, empty and conflict flags, and its graph lane. Without `revset` it lists what is not on the trunk yet — `trunk()..` the working copies and the local bookmarks — plus the trunk's last revisions (git: HEAD, the local branches and every worktree's HEAD). Read-only.",
  input: Schema.Struct({
    root: Root,
    thread: Thread,
    revset: Schema.optionalKey(RevisionRef).annotate({
      description: 'A jj revset, or git revisions separated by spaces (`origin/main..HEAD`). Defaults to the current view described above.',
    }),
    limit: Schema.optionalKey(Schema.Int.check(Schema.isBetween({ minimum: 1, maximum: 1_000 }))).annotate({
      description: 'Most revisions to list; default 200.',
    }),
    hideEmpty: Schema.optionalKey(Schema.Boolean).annotate({
      description: 'Leave out revisions that change nothing (a parked `wip`), except the current one and those a bookmark names; default false.',
    }),
  }),
  output: Schema.Struct({
    ...Located,
    /** The revset or revision range that was read. */
    revset: Schema.String,
    revisions: Schema.Array(VcsRevision),
    /** More revisions matched than `limit` listed. */
    truncated: Schema.Boolean,
    landmarks: Schema.Array(VcsLandmark),
  }),
  error: VcsError,
})

export const VcsFileChange = Schema.Struct({
  path: Schema.String,
  status: Schema.Literals(['added', 'modified', 'deleted', 'renamed', 'copied']),
  /** Lines the revision added and removed in this file; null when the revision's patch was too large to count. */
  additions: Schema.NullOr(Schema.Int),
  deletions: Schema.NullOr(Schema.Int),
})
export type VcsFileChange = typeof VcsFileChange.Type

export const vcsShow = defineOperation({
  id: 'vcs.show',
  kind: 'query',
  description:
    "One revision of a jj or git repository: its whole description and the files it changed, with each file's status and its added and removed line counts. Read-only.",
  input: Schema.Struct({ root: Root, thread: Thread, revision: RevisionRef }),
  output: Schema.Struct({ ...Located, changeId: Schema.String, commitId: Schema.String, description: Schema.String, files: Schema.Array(VcsFileChange) }),
  error: VcsError,
})

const WriteOutput = Schema.Struct({
  ...Located,
  /** What the command printed, trimmed: jj and git report fetches, pushes and undos on stderr. */
  output: Schema.String,
})

export const vcsFetch = defineOperation({
  id: 'vcs.fetch',
  kind: 'mutation',
  description: `Fetches a jj or git repository's remotes (\`jj git fetch\`, \`git fetch\`): remote bookmarks and branches move, local work is untouched. ${mutates}`,
  input: Schema.Struct({
    root: Root,
    thread: Thread,
    remote: Schema.optionalKey(Schema.Trimmed.check(Schema.isNonEmpty(), Schema.isPattern(/^[^-]/))).annotate({
      description: 'One remote to fetch; default the system’s own default (jj: `git.fetch`, git: the upstream or origin).',
    }),
  }),
  output: WriteOutput,
  error: VcsError,
})

export const vcsPush = defineOperation({
  id: 'vcs.push',
  kind: 'mutation',
  description: `Pushes to a remote (\`jj git push\`, \`git push\`): without \`bookmark\`, jj pushes the tracked bookmarks that moved and git pushes the current branch to its upstream. Never forced. Requires \`confirm: true\`. ${mutates}`,
  input: Schema.Struct({
    root: Root,
    thread: Thread,
    bookmark: Schema.optionalKey(Schema.Trimmed.check(Schema.isNonEmpty(), Schema.isPattern(/^[^-]/))).annotate({
      description: 'One bookmark (jj) or branch (git) to push.',
    }),
    confirm: Schema.Literal(true).annotate({ description: 'Must be true: everyone with access to the remote sees what is pushed.' }),
  }),
  output: WriteOutput,
  error: VcsError,
})

export const vcsUndo = defineOperation({
  id: 'vcs.undo',
  kind: 'mutation',
  description: `Undoes the last jj operation (\`jj undo\`); \`jj redo\` or the operation log brings it back. Git has no operation log, so a git repository refuses. ${mutates}`,
  input: Schema.Struct({ root: Root, thread: Thread }),
  output: WriteOutput,
  error: VcsError,
})

/** DSH's lazy patch: one revision's unified diff, or one file's, read when a person opens it. */
export const vcsDiff = defineOperation({
  id: 'vcs.diff',
  kind: 'query',
  description:
    'The unified (git-format) patch of one revision of a jj or git repository, or of one file of it (`path`, relative to the root). Bounded: `truncated` says the patch was cut at its first 512 KB. Read-only.',
  input: Schema.Struct({
    root: Root,
    thread: Thread,
    revision: RevisionRef,
    path: Schema.optionalKey(Schema.String.check(Schema.isNonEmpty(), Schema.isMaxLength(4_096))).annotate({
      description: 'One file, relative to the repository root.',
    }),
  }),
  output: Schema.Struct({ ...Located, patch: Schema.String, truncated: Schema.Boolean }),
  error: VcsError,
})

export const vcsOperations = [vcsLog, vcsShow, vcsDiff, vcsFetch, vcsPush, vcsUndo] as const
