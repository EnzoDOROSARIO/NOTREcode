import { type ScreenRow, type ScreenSpec, ScreenSpecs } from '@maocode/cli-plugin/tui'
import { Schema } from 'effect'

/** What `leftovers.list` answers: the items, and one report per kind that says whether it could be read. */
const LeftoverList = Schema.Struct({
  items: Schema.Array(
    Schema.Struct({
      id: Schema.String,
      kind: Schema.String,
      title: Schema.String,
      detail: Schema.String,
      removable: Schema.Boolean,
      blocker: Schema.NullOr(Schema.String),
      ownerGone: Schema.Boolean,
    }),
  ),
  kinds: Schema.Array(Schema.Struct({ kind: Schema.String, state: Schema.String, count: Schema.Int, message: Schema.NullOr(Schema.String) })),
})

const Removal = Schema.Struct({
  outcomes: Schema.Array(Schema.Struct({ id: Schema.String, removed: Schema.Boolean, message: Schema.String })),
})

const keyOf = (row: ScreenRow) => ScreenSpecs.decode(Schema.Struct({ id: Schema.String }), row.data).id

const rows = (output: Schema.Json): ReadonlyArray<ScreenRow> =>
  ScreenSpecs.decode(LeftoverList, output).items.map(item => ({
    key: item.id,
    label: `${item.removable ? (item.ownerGone ? '✗' : '●') : '!'} ${item.title}`,
    detail: [item.kind, item.ownerGone ? 'its owner is gone' : null, item.blocker ?? item.detail].filter(part => part !== null).join(' · '),
    section: item.removable ? (item.ownerGone ? 'owner gone' : 'removable') : 'blocked',
    data: { id: item.id },
  }))

const removalText = (output: Schema.Json): string => {
  const { outcomes } = ScreenSpecs.decode(Removal, output)
  if (outcomes.length === 0) return 'nothing was removed.'
  return outcomes.map(outcome => `${outcome.removed ? 'removed' : 'kept'} ${outcome.id}: ${outcome.message}`).join('\n')
}

/** Every leftover with its kind, its owner and its blocker: `x` removes the row after a second press. */
const leftoversScreen: ScreenSpec = {
  id: 'leftovers',
  title: 'Leftovers',
  slash: 'leftovers',
  load: { operation: 'leftovers.list', input: () => ({}) },
  rows,
  actions: [
    {
      key: 'x',
      label: 'Remove',
      operation: 'leftovers.remove',
      input: row => ({ ids: [keyOf(row)], confirm: true }),
      confirm: true,
      after: 'result',
      format: removalText,
    },
  ],
}

export default leftoversScreen
