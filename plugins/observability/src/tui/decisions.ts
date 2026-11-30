import { type ScreenRow, type ScreenSpec, ScreenSpecs } from '@maocode/cli-plugin/tui'
import { decisionsRecent } from '@maocode/observability/contracts'
import { Schema } from 'effect'

/**
 * The guard verdicts the decision ring kept: what an operation asked, which contribution refused it and why. Newest
 * first inside each verdict, so the last thing the harness refused is the first row. Read-only: a decision is a record
 * of what a guard already decided, never something the terminal can take back. `⏎` reads the same verdicts as full text,
 * so the whole reason a guard gave stays readable past the row a compact list can hold.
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

/** The verdicts in the order both views read them: the same entries, so the detail never contradicts the row above it. */
const ordered = (entries: ReadonlyArray<Entry>): ReadonlyArray<Entry> =>
  [...entries].toSorted((left, right) => rank(left.verdict._tag) - rank(right.verdict._tag) || right.sequence - left.sequence)

const rows = (output: Schema.Json): ReadonlyArray<ScreenRow> => {
  const newestFirst = ordered(ScreenSpecs.decode(Recent, output).entries)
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

/** One verdict's own lines: the whole reason it gave, and the ids the entry was recorded with. */
const entryLines = (entry: Entry): ReadonlyArray<string> => [
  `${mark(entry)} ${entry.verdict._tag.toLowerCase()} · ${entry.operationId}`,
  `  contribution: ${entry.contribution}`,
  ...(entry.verdict._tag === 'Deny' || entry.verdict._tag === 'Ask' ? [`  reason: ${entry.verdict.reason}`] : []),
  ...(entry.approvedBy === undefined ? [] : [`  approved by: ${entry.approvedBy}`]),
  `  correlation id: ${entry.correlationId}`,
]

/**
 * The same verdicts as full text, one block per entry: nothing is cut, so a reason longer than a row wraps here instead
 * of ending in an ellipsis, and the correlation id stays the one the call was recorded with. The result view scrolls it,
 * which is what makes the whole ring's fifty readable.
 */
const details = (output: Schema.Json): string => {
  const entries = ordered(ScreenSpecs.decode(Recent, output).entries)
  if (entries.length === 0) return 'no decision yet: a guard records one when it refuses a call'
  return [`${entries.length} ${entries.length === 1 ? 'verdict' : 'verdicts'} · newest first`, ...entries.flatMap(entry => ['', ...entryLines(entry)])].join(
    '\n',
  )
}

/** The last guard verdicts, refusals first: which operation, which contribution, and the reason it gave. */
const decisionsScreen: ScreenSpec = {
  id: 'decisions',
  title: 'Decisions',
  slash: 'decisions',
  load: { operation: decisionsRecent.id, input: () => ({ limit: 50 }) },
  when: model => model.channel === 'local' || (model.tools ?? []).some(tool => tool.operation === decisionsRecent.id),
  rows,
  actions: [
    {
      key: 'return',
      label: 'Details',
      operation: decisionsRecent.id,
      // The whole ring, not the picked row: `decisions.recent` is a list read, and the same bound the screen loads.
      input: () => ({ limit: 50 }),
      confirm: false,
      after: 'result',
      format: details,
    },
  ],
}

export default decisionsScreen
