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

const Forgotten = Schema.Struct({ id: Schema.String, forgotten: Schema.Boolean })

const RowKey = Schema.Struct({ id: Schema.String })

const keyOf = (row: ScreenRow) => ScreenSpecs.decode(RowKey, row.data).id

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

const rows = (output: Schema.Json): ReadonlyArray<ScreenRow> => {
  const notes = ScreenSpecs.decode(Schema.Array(Note), output).toSorted(order)
  // No note at all: one row names the key that writes the first one, instead of an empty list whose own keys do nothing.
  if (notes.length === 0) return [{ key: 'empty', label: 'No note yet', detail: 'press n to write one', section: '', data: {} }]
  return notes.map(note => ({
    key: note.id,
    label: `◇ ${firstLine(note.text)}`,
    detail: detailOf(note),
    section: note.scope,
    data: { id: note.id },
  }))
}

const forgottenText = (output: Schema.Json): string => {
  const forgotten = ScreenSpecs.decode(Forgotten, output)
  return forgotten.forgotten ? `forgot ${forgotten.id}` : `${forgotten.id} was already gone`
}

/**
 * The notes this installation keeps: `/memory` lists them, `/` searches them, `n` writes one and `x` forgets one. Every
 * key runs an operation the kernel exposes, so the same screen works on a remote connection that offers them; `x` asks
 * before it runs, because a forgotten note is gone for good.
 */
const memoryScreen: ScreenSpec = {
  id: 'memory',
  title: 'Memory',
  slash: 'memory',
  load: { operation: 'memory.list', input: () => ({}) },
  rows,
  actions: [
    {
      key: '/',
      label: 'Search',
      operation: 'memory.search',
      input: () => ({ query: '' }),
      confirm: false,
      after: 'form',
    },
    {
      key: 'n',
      label: 'Add a note',
      operation: 'memory.note',
      input: () => ({ scope: 'project', kind: 'project', text: '' }),
      confirm: false,
      after: 'form',
    },
    {
      key: 'x',
      label: 'Forget',
      operation: 'memory.forget',
      input: row => {
        if (row.key === 'empty') throw new Error('there is no note to forget yet: press n to write one')
        return { id: keyOf(row), confirm: true }
      },
      confirm: true,
      after: 'result',
      format: forgottenText,
    },
  ],
}

export default memoryScreen
