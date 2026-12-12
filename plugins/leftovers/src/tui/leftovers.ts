import { type ScreenRow, type ScreenSpec, ScreenSpecs } from '@notrecode/cli-plugin/tui'
import { Result, Schema } from 'effect'

/** What `leftovers.list` answers: the items, and one report per kind that says whether it could be read. */
const KindReport = Schema.Struct({ kind: Schema.String, state: Schema.String, count: Schema.Int, message: Schema.NullOr(Schema.String) })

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
  kinds: Schema.Array(KindReport),
})

const Removal = Schema.Struct({
  outcomes: Schema.Array(Schema.Struct({ id: Schema.String, removed: Schema.Boolean, message: Schema.String })),
})

/** A diagnostic row's payload: the kind it names. */
const KindRow = Schema.Struct({ kind: Schema.String })

/** An item row's payload: the id it names. */
const IdRow = Schema.Struct({ id: Schema.String })

/** The kind a diagnostic row names; `null` on an item row, which names an id instead. */
const kindOf = (row: ScreenRow): string | null => {
  const decoded = Schema.decodeUnknownResult(KindRow)(row.data)
  return Result.isSuccess(decoded) ? decoded.success.kind : null
}

/** The id a removal takes, or `null` on a row that names none: a kind that could not be read listed nothing to remove. */
const idOf = (row: ScreenRow): string | null => {
  const decoded = Schema.decodeUnknownResult(IdRow)(row.data)
  return Result.isSuccess(decoded) ? decoded.success.id : null
}

/** What a kind's state means where the person reads it: the two ways a scan comes back without an answer. */
const stateWords = (state: string): string =>
  state === 'unavailable' ? 'no plugin reads it' : state === 'failed' ? 'the read failed' : `the read answered ${state}`

/**
 * One diagnostic row per kind that did not read cleanly, before the items: a preview missing a part of itself is not a
 * clean preview, so what could not be checked comes first, with the reason and the recovery `leftovers.list` reported.
 * The row names a kind and no id, so `x` refuses on it instead of removing something nobody saw.
 */
const diagnostics = (reports: ReadonlyArray<typeof KindReport.Type>): ReadonlyArray<ScreenRow> =>
  reports
    .filter(report => report.state !== 'ok')
    .map(report => ({
      key: `kind:${report.kind}`,
      label: `? ${report.kind}`,
      detail: `${stateWords(report.state)} · ${report.message ?? 'no reason was reported'}`,
      section: 'not checked',
      data: { kind: report.kind },
    }))

const rows = (output: Schema.Json): ReadonlyArray<ScreenRow> => {
  const { items, kinds } = ScreenSpecs.decode(LeftoverList, output)
  return [
    ...diagnostics(kinds),
    ...items.map(item => ({
      key: item.id,
      label: `${item.removable ? (item.ownerGone ? '✗' : '●') : '!'} ${item.title}`,
      detail: [item.kind, item.ownerGone ? 'its owner is gone' : null, item.blocker ?? item.detail].filter(part => part !== null).join(' · '),
      section: item.removable ? (item.ownerGone ? 'owner gone' : 'removable') : 'blocked',
      data: { id: item.id },
    })),
  ]
}

const removalText = (output: Schema.Json): string => {
  const { outcomes } = ScreenSpecs.decode(Removal, output)
  if (outcomes.length === 0) return 'nothing was removed.'
  return outcomes.map(outcome => `${outcome.removed ? 'removed' : 'kept'} ${outcome.id}: ${outcome.message}`).join('\n')
}

/**
 * Every leftover with its kind, its owner and its blocker: `x` removes the row after a second press. The kinds that
 * could not be checked lead the list as their own rows, which name no id and so remove nothing.
 */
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
      input: row => {
        const id = idOf(row)
        if (id === null) throw new Error(`nothing to remove: ${kindOf(row) ?? row.key} could not be checked (its row says why)`)
        return { ids: [id], confirm: true }
      },
      confirm: true,
      after: 'result',
      format: removalText,
    },
  ],
}

export default leftoversScreen
