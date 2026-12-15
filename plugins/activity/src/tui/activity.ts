import { type ScreenRow, type ScreenSpec, ScreenSpecs, type ScreenRowsContext } from '@notrecode/cli-plugin/tui'
import { Schema } from 'effect'
import { TextKit } from '@notrecode/runtime-contracts/text'
import { WallClock } from '@notrecode/runtime-contracts/wall-clock'

/**
 * The Activity screen (channel-parity rank 7, the TUI half): one timeline of what happened in this installation, the same
 * `activity.list` read `notre activity` prints, so a person in the terminal sees what the web panel and the CLI show.
 * Rows are newest first and carry one summary line each — no payload — and an entry that names a thread opens it, so the
 * timeline is a way into the work it lists. `w` and `e` re-read the same window at a minimum level, and Enter on an entry
 * shows it in full: its detail and the command that digs in.
 */

/** How far back the screen reads, in `activity.list`'s own window format. */
const window = '7d'
const windowPhrase = '7 days'

const Entry = Schema.Struct({
  id: Schema.String,
  kind: Schema.String,
  at: Schema.Int,
  level: Schema.Literals(['info', 'warn', 'error']),
  title: Schema.String,
  detail: Schema.NullOr(Schema.String),
  thread: Schema.NullOr(Schema.String),
  project: Schema.NullOr(Schema.String),
  inspect: Schema.NullOr(Schema.String),
})

const KindReport = Schema.Struct({ kind: Schema.String, state: Schema.String, count: Schema.Int, message: Schema.NullOr(Schema.String) })

/** What `activity.list` answers: the merged entries and one report per configured kind. */
const Timeline = Schema.Struct({ entries: Schema.Array(Entry), kinds: Schema.Array(KindReport) })

const RowKey = Schema.Struct({ kind: Schema.String, thread: Schema.NullOr(Schema.String) })

const kindOf = (row: ScreenRow) => ScreenSpecs.decode(RowKey, row.data).kind

const threadOf = (row: ScreenRow) => ScreenSpecs.decode(RowKey, row.data).thread

/** Each level's one glyph, so a monochrome terminal reads the level from the row. */
const marks = { error: '✗', warn: '!', info: '●' } as const

/** A directory's own name, so a project reads short in a row instead of spelling its whole path. */
const projectName = (path: string) =>
  path
    .split('/')
    .filter(part => part.length > 0)
    .at(-1) ?? path

type Kind = Schema.Schema.Type<typeof KindReport>

/** A kind's state as a row reads it: one glyph and the kind's own key, so a monochrome terminal sees it too. */
const reportLabel = (kind: Kind) => `! ${kind.kind} ${kind.state}`

/** Why a kind is not readable, in the words the operation gave: a report is never a dead end. */
const reportReason = (kind: Kind) => kind.message ?? 'this kind could not be read'

/** Every kind that did not answer `ok`, in the configured order: one entry never hides the others' reports. */
const unreadKinds = (kinds: ReadonlyArray<Kind>) => kinds.filter(kind => kind.state !== 'ok')

/**
 * The kinds that did not answer, as one compact section after the result's own rows: one line per kind, its reason
 * included (`! build failed · Reading build activity failed: …`). Empty when every kind answered, so an all-ok result is
 * exactly the rows it matched, and a source failure never adds a row to the count the header states.
 */
const reportLines = (kinds: ReadonlyArray<Kind>): ReadonlyArray<string> => {
  const unread = unreadKinds(kinds)
  if (unread.length === 0) return []
  return ['', `${TextKit.plural({ count: unread.length, one: 'kind' })} not read`, ...unread.map(kind => `${reportLabel(kind)} · ${reportReason(kind)}`)]
}

/**
 * One row per entry, in the order `activity.list` merged them (newest first), then one row per kind that could not be
 * read: an unreadable kind is reported, never hidden, exactly as the operation reports it.
 */
const rows = (output: Schema.Json, _also?: Schema.Json, context: ScreenRowsContext = { now: WallClock.currentTimeMillis() }): ReadonlyArray<ScreenRow> => {
  const timeline = ScreenSpecs.decode(Timeline, output)
  const entries: ReadonlyArray<ScreenRow> = timeline.entries.map(entry => ({
    key: entry.id,
    label: `${marks[entry.level]} ${entry.title}`,
    detail: [
      entry.kind,
      TextKit.age({ now: context.now, at: entry.at, style: 'detail' }),
      entry.thread === null ? null : 'a thread',
      entry.project === null ? null : projectName(entry.project),
      entry.inspect === null ? null : `→ ${entry.inspect}`,
    ]
      .filter(part => part !== null)
      .join(' · '),
    data: { kind: entry.kind, thread: entry.thread },
  }))
  const unread: ReadonlyArray<ScreenRow> = unreadKinds(timeline.kinds).map(kind => ({
    key: `kind:${kind.kind}`,
    label: reportLabel(kind),
    detail: reportReason(kind),
    section: 'not read',
    data: { kind: kind.kind, thread: null },
  }))
  return [...entries, ...unread]
}

/** An entry in full: its title, where and when, the command that digs in, then the detail a row has no room for. */
const fullLines = (entry: Schema.Schema.Type<typeof Entry>): ReadonlyArray<string> => [
  `${marks[entry.level]} ${entry.title}`,
  `  ${entry.kind} · ${TextKit.age({ now: WallClock.currentTimeMillis(), at: entry.at, style: 'detail' })}${entry.thread === null ? '' : ' · a thread'}${entry.inspect === null ? '' : ` · → ${entry.inspect}`}`,
  ...(entry.detail === null ? [] : [`  ${entry.detail}`]),
]

const nothingText = (kinds: ReadonlyArray<Schema.Schema.Type<typeof KindReport>>) =>
  `nothing in the last ${windowPhrase} · ${kinds.map(kind => `${kind.kind} ${kind.state}`).join(', ')}`

/** The entries a minimum level left, with the count the header states, then the kinds that never answered. */
const levelText = (level: 'warn' | 'error') => (output: Schema.Json) => {
  const timeline = ScreenSpecs.decode(Timeline, output)
  const count = timeline.entries.length
  if (count === 0) return nothingText(timeline.kinds)
  const header = `${level === 'error' ? 'errors' : 'warn or above'}, last ${windowPhrase} · ${TextKit.plural({ count: count, one: 'entry', many: 'entries' })}`
  return [header, ...timeline.entries.flatMap(entry => ['', ...fullLines(entry)]), ...reportLines(timeline.kinds)].join('\n')
}

/** Every entry of one kind in full: what Enter on a row reads, and the detail a row's one line leaves out. */
const kindText = (output: Schema.Json) => {
  const timeline = ScreenSpecs.decode(Timeline, output)
  const first = timeline.entries[0]
  if (first === undefined) return nothingText(timeline.kinds)
  const count = timeline.entries.length
  const header = `every ${first.kind} entry, last ${windowPhrase} · ${TextKit.plural({ count: count, one: 'entry', many: 'entries' })}`
  return [header, ...timeline.entries.flatMap(entry => ['', ...fullLines(entry)])].join('\n')
}

/** One timeline of what happened: `w`/`e` narrow it by level, Enter shows an entry or opens the thread it names. */
const activityScreen: ScreenSpec = {
  id: 'activity',
  title: 'Activity',
  slash: 'activity',
  load: { operation: 'activity.list', input: () => ({ since: window }) },
  rows,
  open: threadOf,
  actions: [
    {
      key: 'w',
      label: 'Warn and up',
      operation: 'activity.list',
      input: () => ({ since: window, level: 'warn' }),
      confirm: false,
      after: 'result',
      format: levelText('warn'),
    },
    {
      key: 'e',
      label: 'Errors',
      operation: 'activity.list',
      input: () => ({ since: window, level: 'error' }),
      confirm: false,
      after: 'result',
      format: levelText('error'),
    },
    {
      key: 'return',
      label: 'Show',
      operation: 'activity.list',
      input: row => ({ since: window, kinds: [kindOf(row)] }),
      confirm: false,
      after: 'result',
      format: kindText,
    },
  ],
}

export default activityScreen
