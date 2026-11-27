import { Schema } from 'effect'
import { type ScreenRow, type ScreenSpec, ScreenSpecs } from './spec.ts'

const Workspace = Schema.Struct({
  thread: Schema.String,
  project: Schema.String,
  name: Schema.String,
  path: Schema.String,
  base: Schema.String,
  vcs: Schema.Literals(['jj', 'git', 'multi']),
  repos: Schema.Array(Schema.Struct({ name: Schema.String, path: Schema.String, base: Schema.String })),
})

const WorkspaceStatus = Schema.Struct({
  workspace: Workspace,
  status: Schema.String,
  revisions: Schema.Array(Schema.Struct({ changeId: Schema.String, description: Schema.String, conflicted: Schema.Boolean, empty: Schema.Boolean })),
})

const WorkspaceDiff = Schema.Struct({
  base: Schema.String,
  patch: Schema.String,
  truncated: Schema.Boolean,
  repos: Schema.Array(Schema.Struct({ name: Schema.String, base: Schema.String, patch: Schema.String, truncated: Schema.Boolean })),
})

const RowKey = Schema.Struct({ thread: Schema.String })

const threadOf = (row: ScreenRow) => ScreenSpecs.decode(RowKey, row.data).thread

/** The project a workspace belongs to: what Tab groups the rows by. */
const projectOf = (path: string) =>
  path
    .split('/')
    .filter(part => part.length > 0)
    .at(-1) ?? path

const rows = (output: Schema.Json): ReadonlyArray<ScreenRow> =>
  ScreenSpecs.decode(Schema.Array(Workspace), output).map(workspace => ({
    key: workspace.thread,
    label: `${workspace.name} · ${workspace.vcs}${workspace.repos.length === 0 ? '' : ` · ${workspace.repos.length} repos`}`,
    detail: `base ${workspace.base} · ${workspace.path}`,
    section: projectOf(workspace.project),
    data: { thread: workspace.thread },
  }))

/** What a workspace is at: its base, the revisions it holds above it, and `jj status` of its working copy. */
const statusText = (output: Schema.Json): string => {
  const status = ScreenSpecs.decode(WorkspaceStatus, output)
  const count = status.revisions.length
  return [
    `${status.workspace.name} · base ${status.workspace.base} · ${count} ${count === 1 ? 'revision' : 'revisions'} above it`,
    ...(status.revisions.length === 0
      ? []
      : status.revisions.map(revision => `${revision.conflicted ? '✗' : '●'} ${revision.changeId} ${revision.description}`)),
    '',
    ...status.status.split('\n'),
  ].join('\n')
}

/** What a workspace changed against its base, per member repository. */
const diffText = (output: Schema.Json): string => {
  const diff = ScreenSpecs.decode(WorkspaceDiff, output)
  return [
    `diff against ${diff.base}${diff.truncated ? ' · cut, narrow the work' : ''}`,
    ...diff.patch.split('\n'),
    ...diff.repos.flatMap(repo => [`${repo.name} · against ${repo.base}${repo.truncated ? ' · cut, narrow the work' : ''}`, ...repo.patch.split('\n')]),
  ].join('\n')
}

/** Every thread workspace: its status with `s`, its patch with `d`, and `i` / `x` to integrate or remove it. */
export const workspacesScreen: ScreenSpec = {
  id: 'workspaces',
  title: 'Workspaces',
  slash: 'workspaces',
  load: { operation: 'workspaces.list', input: () => ({}) },
  rows,
  actions: [
    {
      key: 's',
      label: 'Status',
      operation: 'workspaces.status',
      input: row => ({ thread: threadOf(row) }),
      confirm: false,
      after: 'result',
      format: statusText,
    },
    {
      key: 'd',
      label: 'Diff',
      operation: 'workspaces.diff',
      input: row => ({ thread: threadOf(row) }),
      confirm: false,
      after: 'result',
      format: diffText,
      patch: true,
    },
    {
      key: 'i',
      label: 'Integrate',
      operation: 'workspaces.integrate',
      input: row => ({ thread: threadOf(row) }),
      confirm: true,
      after: 'reload',
    },
    {
      key: 'x',
      label: 'Remove',
      operation: 'workspaces.remove',
      input: row => ({ thread: threadOf(row), confirm: true }),
      confirm: true,
      after: 'reload',
    },
  ],
}
