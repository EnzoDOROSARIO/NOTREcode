import { type ScreenRow, type ScreenSpec, ScreenSpecs } from '@maocode/cli-plugin/tui'
import { Schema } from 'effect'

/**
 * One note as `memory.list` and `memory.search` answer it: the plugin's `Note` contract, read once at the screen
 * boundary so the rows below take the decoded type.
 */
const Note = Schema.Struct({
  id: Schema.String,
  scope: Schema.Literals(['personal', 'project', 'team']),
  kind: Schema.Literals(['user', 'feedback', 'project', 'reference']),
  text: Schema.String,
  tags: Schema.Array(Schema.String),
  project: Schema.NullOr(Schema.String),
  thread: Schema.NullOr(Schema.String),
  redactions: Schema.Int,
  createdAt: Schema.Int,
})

/** The first line of a note: one row is one note, and the body is what the operation's own result shows. */
const firstLine = (text: string) => text.split('\n')[0] ?? ''

/** What a note is and where it lives, on one muted line under its text. */
const detailOf = (note: Schema.Schema.Type<typeof Note>) =>
  [
    note.kind,
    note.scope,
    ...(note.project === null ? [] : [note.project]),
    ...note.tags.map(tag => `#${tag}`),
    ...(note.redactions === 0 ? [] : [`${note.redactions} redacted`]),
  ].join(' · ')

/** The scopes in the order the plugin declares them (`personal`, `project`, `team`): Tab walks the screen this way. */
const scopeOrder: ReadonlyArray<string> = ['personal', 'project', 'team']

/**
 * One row per note under the scope it lives in, newest first inside each scope. A tie on the millisecond falls back to
 * the text, so the order never depends on a note's id (which is random) and the frame a reader sees is stable.
 */
const order = (left: Schema.Schema.Type<typeof Note>, right: Schema.Schema.Type<typeof Note>): number =>
  scopeOrder.indexOf(left.scope) - scopeOrder.indexOf(right.scope) ||
  right.createdAt - left.createdAt ||
  (left.text < right.text ? -1 : left.text > right.text ? 1 : 0)

const rows = (output: Schema.Json): ReadonlyArray<ScreenRow> =>
  ScreenSpecs.decode(Schema.Array(Note), output)
    .toSorted(order)
    .map(note => ({
      key: note.id,
      label: `◇ ${firstLine(note.text)}`,
      detail: detailOf(note),
      section: note.scope,
      data: { id: note.id },
    }))

/**
 * The notes this installation keeps: `/memory` lists them under the scope each one lives in, newest first.
 */
const memoryScreen: ScreenSpec = {
  id: 'memory',
  title: 'Memory',
  slash: 'memory',
  load: { operation: 'memory.list', input: () => ({}) },
  rows,
  actions: [],
}

export default memoryScreen
