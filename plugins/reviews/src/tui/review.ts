import { Schema } from 'effect'
import { type ScreenRow, type ScreenSpec, ScreenSpecs } from '@maocode/cli-plugin/tui'

const DiffLine = Schema.Struct({
  kind: Schema.Literals(['context', 'add', 'delete']),
  text: Schema.String,
  oldLine: Schema.NullOr(Schema.Int),
  newLine: Schema.NullOr(Schema.Int),
})

const DiffHunk = Schema.Struct({
  header: Schema.String,
  lines: Schema.Array(DiffLine),
})

const DiffFile = Schema.Struct({
  path: Schema.String,
  oldPath: Schema.NullOr(Schema.String),
  status: Schema.Literals(['added', 'modified', 'deleted', 'renamed']),
  additions: Schema.Int,
  deletions: Schema.Int,
  binary: Schema.Boolean,
  hunks: Schema.Array(DiffHunk),
})

const ThreadComment = Schema.Struct({
  file: Schema.String,
  line: Schema.Int,
  body: Schema.String,
  delivered: Schema.Boolean,
})

const ThreadDiff = Schema.Struct({
  threadId: Schema.String,
  base: Schema.String,
  source: Schema.Literals(['jj', 'none']),
  files: Schema.Array(DiffFile),
  stats: Schema.Struct({ files: Schema.Int, additions: Schema.Int, deletions: Schema.Int, binary: Schema.Int }),
  repos: Schema.Array(Schema.Struct({ name: Schema.String, base: Schema.String })),
  comments: Schema.Array(ThreadComment),
  truncated: Schema.Boolean,
  note: Schema.NullOr(Schema.String),
})

const RowKey = Schema.Struct({ threadId: Schema.String })

const threadOf = (row: ScreenRow) => ScreenSpecs.decode(RowKey, row.data).threadId

/** The letter a diff reader scans for first: what happened to the file. */
const letter = { added: 'A', modified: 'M', deleted: 'D', renamed: 'R' } as const

const directoryOf = (path: string) => (path.includes('/') ? path.slice(0, path.lastIndexOf('/')) : '.')

/** The lines of one file as a unified patch: its two paths, then each hunk with its sign kept. */
const filePatch = (file: Schema.Schema.Type<typeof DiffFile>) => [
  `--- a/${file.oldPath ?? file.path}`,
  `+++ b/${file.path}`,
  ...file.hunks.flatMap(hunk => [hunk.header, ...hunk.lines.map(line => `${line.kind === 'add' ? '+' : line.kind === 'delete' ? '-' : ' '}${line.text}`)]),
]

/** A thread's whole change set: the totals, the comments waiting on it, then every file's patch. */
const diffText = (output: Schema.Json): string => {
  const diff = ScreenSpecs.decode(ThreadDiff, output)
  if (diff.source === 'none') return ['no workspace', ...(diff.note === null ? [] : [diff.note])].join('\n')
  const lines = [
    `${diff.stats.files} ${diff.stats.files === 1 ? 'file' : 'files'}, +${diff.stats.additions} −${diff.stats.deletions}${diff.stats.binary === 0 ? '' : ` · ${diff.stats.binary} binary`}${diff.truncated ? ' · truncated' : ''}`,
    ...(diff.base === '' ? [] : [`base ${diff.base.slice(0, 12)}`]),
    ...(diff.comments.length === 0
      ? []
      : ['', ...diff.comments.map(comment => `${comment.file}:${comment.line}  ${comment.delivered ? 'sent' : 'pending'}  ${comment.body}`)]),
    '',
    ...diff.files.flatMap(filePatch),
  ]
  return lines.join('\n')
}

/** Every changed file of the thread's workspace, grouped by directory; `d` opens the whole change set in the pager. */
const reviewScreen: ScreenSpec = {
  id: 'review',
  title: 'Review',
  slash: 'review',
  load: { operation: 'reviews.threadDiff', input: context => ({ threadId: context.thread ?? '' }) },
  rows: output => {
    const diff = ScreenSpecs.decode(ThreadDiff, output)
    if (diff.source === 'none') return [{ key: 'none', label: 'no workspace', detail: diff.note ?? '', section: 'thread', data: { threadId: diff.threadId } }]
    return diff.files.map(file => ({
      key: file.path,
      label: `${letter[file.status]} ${file.path}`,
      detail: [`+${file.additions} −${file.deletions}`, ...(file.binary ? ['binary'] : []), ...(file.oldPath === null ? [] : [`from ${file.oldPath}`])].join(
        ' · ',
      ),
      section: directoryOf(file.path),
      data: { threadId: diff.threadId },
    }))
  },
  actions: [
    {
      key: 'd',
      label: 'Diff',
      operation: 'reviews.threadDiff',
      input: row => ({ threadId: threadOf(row) }),
      confirm: false,
      after: 'result',
      format: diffText,
      patch: true,
    },
  ],
}

export default reviewScreen
