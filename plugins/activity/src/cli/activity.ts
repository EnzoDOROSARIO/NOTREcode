/* oxlint-disable antislop/no-export-bag -- one timeline module: the cursor, the follow loop and the two renderers are
   what the command and its test share, and folding them into a class would only rename what both call. */
import { type ActivityEntry, activityList, type KindReport } from '@maocode/activity/contracts'
import { presentation } from '@maocode/cli-plugin/presentation'
import { Caller, CliSettings, defineCliCommand, Output, render, renderElement } from '@maocode/cli-plugin'
import { Clock, Effect, Ref, Schema } from 'effect'
import { TextKit } from '@maocode/runtime-contracts/text'

/**
 * `mao activity`: the one timeline `activity.list` merges, with `-f/--follow` adding the entries that appear after the
 * first page. Hand-written for the follow loop and the row: the flags are the operation's input, `--json` prints the
 * operation's output, and the text is the one presentation vocabulary (`@maocode/cli-plugin/presentation`) every other
 * command draws with, so a row reads the same here and beside `mao status`.
 *
 * The other channels render the declaration in `@maocode/activity/exposures`; it carries the ISO stamp, because a
 * template cannot look at the clock. A person reads an age instead, which is the one thing the CLI adds.
 *
 * Follow polls the read and keeps a cursor (`at|id` of the newest entry it printed): `activity.list` has no cursor of its
 * own, and re-reading the same window keeps a missed entry from being lost when a kind answers late.
 */

/** What one timeline page holds: the entries and what each configured kind answered. */
type Page = { readonly entries: ReadonlyArray<ActivityEntry>; readonly kinds: ReadonlyArray<KindReport> }

/** Where `-f` resumes: the newest entry it printed, by moment then id, so two entries at one millisecond both print. */
export interface Cursor {
  readonly at: number
  readonly id: string
}

const after = (entry: ActivityEntry, cursor: Cursor): boolean => entry.at > cursor.at || (entry.at === cursor.at && entry.id > cursor.id)

/** The newest entry of a page, or the empty cursor when it has none. */
export const cursorOf = (entries: ReadonlyArray<ActivityEntry>): Cursor =>
  entries.reduce<Cursor>((cursor, entry) => (after(entry, cursor) ? { at: entry.at, id: entry.id } : cursor), { at: 0, id: '' })

/**
 * `mao activity -f`: poll `call` and print only the entries newer than the last one printed. `call` and `emit` are
 * parameters, and their errors and requirements pass through, so a test drives the same loop with `TestClock` and a
 * scripted sequence of pages.
 */
export const followTimeline = <CallError, CallRequirement, EmitError, EmitRequirement>(options: {
  readonly call: Effect.Effect<Page, CallError, CallRequirement>
  readonly emit: (page: Page) => Effect.Effect<void, EmitError, EmitRequirement>
  readonly intervalMs: number
  readonly initial: Cursor
}): Effect.Effect<never, CallError | EmitError, CallRequirement | EmitRequirement> =>
  Effect.gen(function* () {
    const cursor = yield* Ref.make(options.initial)
    return yield* Effect.forever(
      Effect.gen(function* () {
        yield* Effect.sleep(options.intervalMs)
        const page = yield* options.call
        const seen = yield* Ref.get(cursor)
        const fresh = page.entries.filter(entry => after(entry, seen))
        // Nothing new: print nothing, so a quiet installation leaves the terminal quiet.
        if (fresh.length === 0) return
        yield* Ref.set(cursor, cursorOf(fresh))
        // The kinds were reported with the first page; a follow row is an entry, never a repeated kind line.
        yield* options.emit({ entries: fresh, kinds: [] })
      }),
    )
  })

/** The age column: `2m ago` and `Nov 22` both fit, so the kind starts in one cell down the whole page. */
const AgeWidth = 8

/** The kind column: the longest shipped kind (`decision`) fits, and a plugin's own name keeps its row aligned. */
const KindWidth = 8

/** Pads to a count of terminal cells, not characters: a CJK or emoji title must not shift the columns. */
const pad = (text: string, width: number) => `${text}${' '.repeat(Math.max(0, width - presentation.cellWidth(text)))}`

/**
 * The word a level reads as. `info` is the timeline's normal and prints nothing, so the loud rows are the ones that
 * stand out; `warn` and `error` are named in a word (`statusLabel`), never in colour alone.
 */
const levelOf = (level: string, color: boolean): string =>
  level === 'warn'
    ? `${presentation.statusLabel('warning', { color, word: 'warn' })} `
    : level === 'error'
      ? `${presentation.statusLabel('error', { color, word: 'error' })} `
      : ''

/**
 * One line per entry, in the cells a terminal has: how long ago it happened, which kind it is, then what happened and
 * the whole command that digs in. The row is a `presentation.keyValues` block of one row whose key is the two fixed
 * columns, so a title that does not fit wraps under its own start and the command a reader pastes is never cut.
 */
export const rowLines = (options: {
  readonly entries: ReadonlyArray<ActivityEntry>
  readonly now: number
  readonly width: number
  readonly color?: boolean | undefined
}): ReadonlyArray<string> =>
  presentation.keyValues(
    options.entries.map(entry => ({
      key: `${pad(TextKit.age({ now: options.now, at: entry.at, style: 'row' }), AgeWidth)}${pad(entry.kind, KindWidth)}`,
      value: `${levelOf(entry.level, options.color === true)}${entry.title}${entry.inspect === null ? '' : `  next: ${entry.inspect}`}`,
    })),
    { width: options.width },
  )

/** What an empty window says: which scope is empty, and the one read that widens or narrows it. */
export const emptyLines = (): ReadonlyArray<string> =>
  presentation.emptyState({
    subject: 'No activity in this window.',
    next: { command: 'mao activity --since 7d', why: 'or narrow it to the sources that matter with `mao activity --kinds run,plugin`' },
  })

/** The lines beside the rows: an entry's detail and the kinds that could not be read, both diagnostics (stderr). */
const noteLines = (page: Page): ReadonlyArray<string> => [
  ...page.entries.flatMap(entry => (entry.detail === null ? [] : [entry.detail])),
  ...page.kinds.filter(kind => kind.state !== 'ok').map(kind => `${pad(kind.kind, 10)}${pad(kind.state, 12)}${kind.message ?? ''}`),
]

/** A page as a person reads it: rows on stdout, the details and the unreadable kinds on stderr. */
const writePage = (page: Page) =>
  Effect.gen(function* () {
    const out = yield* Output
    const settings = yield* CliSettings
    // A terminal that reports no columns (`0`, or nothing measured one) gets the width these screens are drawn at.
    const width = settings.width === undefined || settings.width <= 0 ? 80 : settings.width
    const now = yield* Clock.currentTimeMillis
    const rows = page.entries.length === 0 ? emptyLines() : rowLines({ entries: page.entries, now, width, color: settings.color })
    for (const line of rows) yield* out.line(line)
    for (const line of noteLines(page)) yield* out.status(line)
  })

const minimumLevel = (level: string | undefined): 'warn' | 'error' | undefined => (level === 'warn' ? 'warn' : level === 'error' ? 'error' : undefined)

/** An input field present only when the flag names it: the operation takes no explicit `undefined`. */
const optional = <Key extends keyof Schema.Schema.Type<typeof activityList.input>>(
  key: Key,
  value: Schema.Schema.Type<typeof activityList.input>[Key] | undefined,
) => (value === undefined ? {} : { [key]: value })

const list = (options: {
  readonly since: string | undefined
  readonly kinds: ReadonlyArray<string> | undefined
  readonly level: string | undefined
  readonly thread: string | undefined
  readonly project: string | undefined
  readonly limit: number | undefined
  readonly follow: boolean
  readonly intervalMs: number | undefined
}) =>
  Effect.gen(function* () {
    const caller = yield* Caller
    const input = {
      ...optional('since', options.since),
      ...optional('kinds', options.kinds === undefined || options.kinds.length === 0 ? undefined : [...options.kinds]),
      ...optional('level', minimumLevel(options.level)),
      ...optional('thread', options.thread),
      ...optional('project', options.project),
      ...optional('limit', options.limit),
    }
    const call = caller.invoke(activityList, input).pipe(Effect.map((page): Page => ({ entries: page.entries, kinds: page.kinds })))
    const first = yield* call
    yield* render(first, writePage(first))
    if (!options.follow) return
    yield* followTimeline({
      call,
      emit: page => renderElement(page, writePage(page)),
      intervalMs: options.intervalMs ?? 1000,
      initial: cursorOf(first.entries),
    })
  })

/**
 * `mao activity`: one timeline of what happened recently, newest first, and with `-f` the entries that appear after the
 * first page. `replaces: ['activity.list']` in the manifest row keeps the generated `mao activity list` away: this is the
 * one timeline command, with the cursor the operation does not carry.
 */
export const activityCommand = defineCliCommand({
  args: Schema.Struct({}),
  flags: Schema.Struct({
    since: Schema.optionalKey(Schema.String.annotate({ description: 'How far back to look: 30m, 2h, 7d (default: every row the kinds still keep).' })),
    kinds: Schema.optionalKey(
      Schema.Array(Schema.String).annotate({
        description: 'Only these kinds (run, decision, trace, health, trigger, plugin, session); repeat the flag for several.',
      }),
    ),
    level: Schema.optionalKey(Schema.String.annotate({ description: 'Minimum level: warn drops info, error keeps only errors.' })),
    thread: Schema.optionalKey(Schema.String.annotate({ description: 'Only entries about this thread.' })),
    project: Schema.optionalKey(Schema.String.annotate({ description: 'Only entries about this project (its absolute path).' })),
    limit: Schema.optionalKey(Schema.Int.annotate({ description: 'Newest n entries (default 100, at most 500).' })),
    follow: Schema.optionalKey(
      Schema.Boolean.annotate({
        description: 'Keep printing: read the timeline again and print only the entries that appeared since the last one.',
      }),
    ),
    interval: Schema.optionalKey(Schema.Int.annotate({ description: 'Follow poll interval in milliseconds (default 1000).' })),
  }),
  flagAliases: { follow: ['f'] },
  run: ({ flags }) =>
    list({
      since: flags.since,
      kinds: flags.kinds,
      level: flags.level,
      thread: flags.thread,
      project: flags.project,
      limit: flags.limit,
      follow: flags.follow ?? false,
      intervalMs: flags.interval,
    }),
})
