import { type ScreenRow, type ScreenSpec, ScreenSpecs } from '@maocode/cli-plugin/tui'
import { Schema } from 'effect'

/**
 * One named draft as `drafts.list` answers it, read once at the screen boundary so the rows below take the decoded type.
 * Only the fields this screen shows: the body and the CRDT state are `drafts.get`'s answer, not a list row's.
 */
const Draft = Schema.Struct({
  id: Schema.String,
  title: Schema.String,
  thread: Schema.NullOr(Schema.String),
  characters: Schema.Int,
  seq: Schema.Int,
  updatedAt: Schema.Int,
})

const DraftList = Schema.Struct({ drafts: Schema.Array(Draft) })

/** What `drafts.get` answers: the draft, its text, and the CRDT state this screen never renders. */
const DraftDocument = Schema.Struct({ draft: Draft, text: Schema.String, seq: Schema.Int })

const Removed = Schema.Struct({ removed: Draft })

const RowKey = Schema.Struct({ draftId: Schema.String })

const keyOf = (row: ScreenRow) => ScreenSpecs.decode(RowKey, row.data).draftId

/**
 * Most recently edited first, a tie on the millisecond falling back to the title: the order never depends on a draft's id
 * (which is random), so the frame a reader sees is stable.
 */
const order = (left: Schema.Schema.Type<typeof Draft>, right: Schema.Schema.Type<typeof Draft>): number =>
  right.updatedAt - left.updatedAt || (left.title < right.title ? -1 : left.title > right.title ? 1 : 0)

/** How a row reads under its title: how much text the draft holds, its log position, and the thread it belongs to. */
const detailOf = (draft: Schema.Schema.Type<typeof Draft>) =>
  [`${draft.characters} characters`, `seq ${draft.seq}`, ...(draft.thread === null ? [] : [`thread ${draft.thread}`])].join(' · ')

const rows = (output: Schema.Json): ReadonlyArray<ScreenRow> => {
  const drafts = ScreenSpecs.decode(DraftList, output).drafts.toSorted(order)
  // No draft at all: one row names the key that creates the first one, instead of an empty list whose own keys do nothing.
  if (drafts.length === 0) return [{ key: 'empty', label: 'No draft yet', detail: 'press n to create one', data: {} }]
  return drafts.map(draft => ({ key: draft.id, label: `▤ ${draft.title}`, detail: detailOf(draft), data: { draftId: draft.id } }))
}

/** A draft is text: the result view shows the whole body under the line that says where it was read. */
const documentText = (output: Schema.Json): string => {
  const { draft, text, seq } = ScreenSpecs.decode(DraftDocument, output)
  return [`${draft.title}`, `${seq} · ${draft.characters} characters`, '', text === '' ? '(no text yet)' : text].join('\n')
}

const removedText = (output: Schema.Json): string => `removed ${ScreenSpecs.decode(Removed, output).removed.title}`

/**
 * The shared drafts this installation keeps: `/drafts` lists them, Enter shows the selected draft's text, `n` creates one
 * from the text typed into its form and `x` removes one after a second press, because a removed draft is gone with its
 * log. Co-editing one draft with another person stays where the carets and merges are visible, in the web composer.
 */
const draftsScreen: ScreenSpec = {
  id: 'drafts',
  title: 'Drafts',
  slash: 'drafts',
  load: { operation: 'drafts.list', input: () => ({}) },
  rows,
  actions: [
    {
      key: 'return',
      label: 'Read',
      operation: 'drafts.get',
      input: row => {
        if (row.key === 'empty') throw new Error('there is no draft to read yet: press n to create one')
        return { draftId: keyOf(row) }
      },
      confirm: false,
      after: 'result',
      format: documentText,
    },
    {
      key: 'n',
      label: 'New draft',
      operation: 'drafts.create',
      input: () => ({ text: '' }),
      confirm: false,
      after: 'form',
    },
    {
      key: 'x',
      label: 'Remove',
      operation: 'drafts.remove',
      input: row => {
        if (row.key === 'empty') throw new Error('there is no draft to remove yet: press n to create one')
        return { draftId: keyOf(row), confirm: true }
      },
      confirm: true,
      after: 'result',
      format: removedText,
    },
  ],
}

export default draftsScreen
