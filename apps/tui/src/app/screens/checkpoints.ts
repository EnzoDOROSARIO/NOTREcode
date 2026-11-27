import { Schema } from 'effect'
import { type ScreenRow, type ScreenSpec, ScreenSpecs } from './spec.ts'

const Checkpoint = Schema.Struct({
  id: Schema.String,
  messageSeq: Schema.Int,
  runId: Schema.NullOr(Schema.String),
  kind: Schema.Literals(['jj', 'repos', 'blobs']),
  workspacePath: Schema.NullOr(Schema.String),
  label: Schema.NullOr(Schema.String),
  fileCount: Schema.Int,
})

const CheckpointDiff = Schema.Struct({
  files: Schema.Array(
    Schema.Struct({
      path: Schema.String,
      change: Schema.Literals(['added', 'modified', 'removed']),
      additions: Schema.NullOr(Schema.Int),
      deletions: Schema.NullOr(Schema.Int),
    }),
  ),
  truncated: Schema.Boolean,
  patch: Schema.String,
  patchTruncated: Schema.Boolean,
  conversation: Schema.Struct({ newMessages: Schema.Int, latestSeq: Schema.NullOr(Schema.Int), truncated: Schema.Boolean }),
})

const Rewind = Schema.Struct({
  files: Schema.NullOr(
    Schema.Struct({
      workspacePath: Schema.String,
      restored: Schema.Int,
      removed: Schema.Int,
      conflicted: Schema.Boolean,
    }),
  ),
  conversation: Schema.NullOr(Schema.Struct({ threadId: Schema.String, messageSeq: Schema.Int })),
})

const RowKey = Schema.Struct({ checkpointId: Schema.String })

const keyOf = (row: ScreenRow) => ScreenSpecs.decode(RowKey, row.data).checkpointId

/** What a checkpoint is, in the user's words: a turn's start, or a manual save point with its label. */
const nameOf = (checkpoint: Schema.Schema.Type<typeof Checkpoint>) => checkpoint.label ?? (checkpoint.runId === null ? 'manual checkpoint' : 'turn start')

const rows = (output: Schema.Json): ReadonlyArray<ScreenRow> =>
  ScreenSpecs.decode(Schema.Array(Checkpoint), output).map(checkpoint => ({
    key: checkpoint.id,
    label: `⟲ ${nameOf(checkpoint)} · seq ${checkpoint.messageSeq}`,
    detail: `${checkpoint.kind} · ${checkpoint.workspacePath ?? `${checkpoint.fileCount} files in storage`}`,
    section: checkpoint.kind,
    data: { checkpointId: checkpoint.id },
  }))

/** What changed since a checkpoint: the files with their line counts, then the patch, then the messages after it. */
const diffText = (output: Schema.Json): string => {
  const diff = ScreenSpecs.decode(CheckpointDiff, output)
  const additions = diff.files.reduce((total, file) => total + (file.additions ?? 0), 0)
  const deletions = diff.files.reduce((total, file) => total + (file.deletions ?? 0), 0)
  const lines = [
    `${diff.files.length} ${diff.files.length === 1 ? 'file' : 'files'}, +${additions} −${deletions} · ${diff.conversation.newMessages} messages after`,
    ...diff.files.map(file => `${file.change}  ${file.path}  +${file.additions ?? '?'} −${file.deletions ?? '?'}`),
    ...(diff.truncated ? ['… more files changed than one page lists'] : []),
    ...(diff.patch === '' ? [] : ['', ...diff.patch.split('\n')]),
    ...(diff.patchTruncated ? ['… the patch was cut: narrow the work, or rewind'] : []),
  ]
  return lines.join('\n')
}

/** What the rewind did: the files it put back and the thread it forked the conversation into. */
const rewindText = (output: Schema.Json): string => {
  const rewind = ScreenSpecs.decode(Rewind, output)
  const files =
    rewind.files === null
      ? 'files: unchanged'
      : `files: ${rewind.files.restored} restored, ${rewind.files.removed} removed${rewind.files.conflicted ? ' · conflicted: resolve it with jj status' : ''}`
  const conversation =
    rewind.conversation === null
      ? 'conversation: unchanged'
      : `conversation: forked into ${rewind.conversation.threadId} at seq ${rewind.conversation.messageSeq}`
  return [files, conversation].join('\n')
}

/** One thread's rewind points: what changed since one with `d`, and back to it with `r` twice. */
export const checkpointsScreen: ScreenSpec = {
  id: 'checkpoints',
  title: 'Checkpoints',
  slash: 'checkpoints',
  load: { operation: 'checkpoints.list', input: context => ({ threadId: context.thread ?? '' }) },
  rows,
  actions: [
    {
      key: 'd',
      label: 'Diff',
      operation: 'checkpoints.diff',
      input: row => ({ checkpointId: keyOf(row) }),
      confirm: false,
      after: 'result',
      format: diffText,
      patch: true,
    },
    {
      key: 'r',
      label: 'Rewind to here',
      operation: 'checkpoints.rewind',
      input: row => ({ checkpointId: keyOf(row), files: true, conversation: true, confirm: true }),
      confirm: true,
      after: 'result',
      format: rewindText,
    },
  ],
}
