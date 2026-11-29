import { type ScreenRow, type ScreenSpec, ScreenSpecs } from '@maocode/cli-plugin/tui'
import { decisionsRecent } from '@maocode/observability/contracts'
import { Schema } from 'effect'

/**
 * The guard verdicts the decision ring kept: what an operation asked, which contribution refused it and why. Newest
 * first inside each verdict, so the last thing the harness refused is the first row. Read-only: a decision is a record
 * of what a guard already decided, never something the terminal can take back.
 */

const Verdict = Schema.Union([
  Schema.TaggedStruct('Allow', {}),
  Schema.TaggedStruct('Defer', {}),
  Schema.TaggedStruct('Ask', { reason: Schema.String }),
  Schema.TaggedStruct('Deny', { reason: Schema.String }),
])

const Recent = Schema.Struct({
  entries: Schema.Array(
    Schema.Struct({
      sequence: Schema.Int,
      operationId: Schema.String,
      contribution: Schema.String,
      verdict: Verdict,
      correlationId: Schema.String,
      approvedBy: Schema.optionalKey(Schema.String),
    }),
  ),
})

type Entry = Schema.Schema.Type<typeof Recent>['entries'][number]

const mark = (entry: Entry) => (entry.verdict._tag === 'Deny' ? '✗' : entry.verdict._tag === 'Ask' ? '?' : '·')

const why = (entry: Entry): string => {
  switch (entry.verdict._tag) {
    case 'Deny':
    case 'Ask':
      return `${entry.contribution} · ${entry.verdict.reason}`
    case 'Allow':
      return entry.approvedBy === undefined ? `${entry.contribution} · allowed` : `${entry.contribution} · approved by ${entry.approvedBy}`
    case 'Defer':
      return `${entry.contribution} · deferred`
  }
}

/** The order the sections appear in: refusals first, then what a person still has to answer. */
const rank = (verdict: Entry['verdict']['_tag']): number => ({ Deny: 0, Ask: 1, Defer: 2, Allow: 3 })[verdict]

const rows = (output: Schema.Json): ReadonlyArray<ScreenRow> => {
  const { entries } = ScreenSpecs.decode(Recent, output)
  const newestFirst = [...entries].toSorted((left, right) => rank(left.verdict._tag) - rank(right.verdict._tag) || right.sequence - left.sequence)
  if (newestFirst.length === 0)
    return [{ key: 'empty', label: 'No decision yet', detail: 'a guard records one when it refuses a call', section: 'deny', data: {} }]
  return newestFirst.map(entry => ({
    key: `decision:${entry.sequence}`,
    label: `${mark(entry)} ${entry.operationId}`,
    detail: why(entry),
    section: entry.verdict._tag.toLowerCase(),
    data: {},
  }))
}

/** The last guard verdicts, refusals first: which operation, which contribution, and the reason it gave. */
const decisionsScreen: ScreenSpec = {
  id: 'decisions',
  title: 'Decisions',
  slash: 'decisions',
  load: { operation: decisionsRecent.id, input: () => ({ limit: 50 }) },
  when: model => model.channel === 'local' || (model.tools ?? []).some(tool => tool.operation === decisionsRecent.id),
  rows,
  actions: [],
}

export default decisionsScreen
